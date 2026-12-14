import { PushApiClient, buildWebPushBody, type FetchLike, type PushConfig, type ViewerPushState } from "./api";
import { base64UrlToUint8Array, uint8ArrayToBase64Url } from "./base64url";
import { defaultStorage, getDeviceId, type KeyValueStore } from "./device-id";
import { EYZFlowPushError } from "./errors";
import { READY_MESSAGE, isOpenMessage, isSubscriptionChangeMessage, pushRefFrom, readOpenParams, type PushOpenEvent } from "./messages";
import { OpenReporter } from "./opens";
import { showSoftPrompt, type PromptOptions, type SoftPromptHandlers } from "./prompt";
import { resolvePrompt, type DashboardPrompt, type PromptBlock, type ResolvedPrompt } from "./prompt-settings";
import { detectSupport, type SupportInfo, type UnsupportedReason } from "./support";

export const DEFAULT_SERVICE_WORKER_PATH = "/eyzflow-push-sw.js";
/** The query parameter of a dashboard preview link: `?eyzflow_prompt_preview=<token>`. */
export const PROMPT_PREVIEW_PARAM = "eyzflow_prompt_preview";
const DAY_MS = 24 * 60 * 60 * 1000;

export interface EYZFlowPushOptions {
  /** The storefront's id, as the EYZFlow dashboard shows it. */
  storefrontId: string;
  /**
   * Gives the signed-in viewer's access token, or null when nobody is signed in. Called before each request, so it
   * may refresh the token. Without a token the library registers nothing.
   */
  accessToken: () => Promise<string | null> | string | null;
  /** Default https://api.eyzflow.com. */
  apiBaseUrl?: string;
  /** Where the site serves eyzflow-push-sw.js, or its own worker that imports it. Default "/eyzflow-push-sw.js". */
  serviceWorkerPath?: string;
  /** The service worker scope. Default "/". */
  serviceWorkerScope?: string;
  /** Your own device id; default the one the EYZFlow players keep in localStorage under "eyzflow.deviceId". */
  deviceId?: string;
  /** The language notifications should be in, e.g. "de". Default the viewer's profile language. */
  locale?: string;
  /**
   * A notification of this site was clicked. Runs in the page the click focused or opened (also when no page of the
   * site was open before), once init has run there. The open itself is reported to EYZFlow by the library.
   */
  onOpen?: (event: PushOpenEvent) => void;
  /** Something went wrong in the background (an automatic sync, the prompt). Calls you make reject instead. */
  onError?: (error: EYZFlowPushError) => void;
  /**
   * The soft prompt. Options given here win over the storefront's prompt settings in the dashboard, which win over
   * the defaults. false turns it off.
   */
  prompt?: PromptOptions | false;
  /**
   * Draws the prompt as your own content block when the dashboard's style is "Custom block". Return false (or
   * throw) to get the standard popup instead; return a function to have it called when the prompt closes. Without
   * it, the standard popup is shown.
   */
  renderPrompt?: (context: PromptRenderContext) => PromptRenderResult;
}

/** What `renderPrompt` gets. */
export interface PromptRenderContext {
  /** The content block chosen in the dashboard, with its texts and pictures per locale. */
  block: PromptBlock;
  /** The page's language, e.g. "de" or "de-AT": pick the block's content for it. */
  locale: string;
  /**
   * Call it straight from the click on your "Allow" button: asks the browser for permission, subscribes, registers
   * and records consent when the dashboard says the prompt asks it. Then closes the block.
   */
  allow: () => void;
  /** Call it for "Not now": keeps the prompt away for the dashboard's snooze days, then closes the block. */
  later: () => void;
  /** A dashboard preview link opened the page: allow() and later() only close the block. */
  preview: boolean;
}

/** false: draw the standard popup instead. A function: called when the prompt closes. Anything else: drawn. */
export type PromptRenderResult = boolean | void | (() => void);

export interface EYZFlowPushState {
  supported: boolean;
  unsupportedReason: UnsupportedReason | null;
  /** The browser's notification permission, or "unsupported". */
  permission: NotificationPermission | "unsupported";
  /** This browser has a push subscription. */
  subscribed: boolean;
  signedIn: boolean;
  /** The backend has this device's subscription for the viewer. Null when unknown (signed out, offline). */
  registered: boolean | null;
  /** The viewer said yes to campaigns on this device. Null when unknown. */
  marketingOptIn: boolean | null;
  /** The storefront has Web Push set up. Null when unknown. */
  configured: boolean | null;
}

interface NotificationApi {
  permission: NotificationPermission;
  requestPermission(callback?: (permission: NotificationPermission) => void): Promise<NotificationPermission> | void;
}

/** What the client touches in the browser. Tests pass their own. */
export interface PushEnv {
  window: Window | null;
  navigator: Navigator | null;
  Notification: NotificationApi | null;
  fetch?: FetchLike;
  storage: KeyValueStore | null;
  now: () => number;
  support?: SupportInfo;
}

export function browserEnv(): PushEnv {
  const w = typeof window !== "undefined" ? window : null;
  return {
    window: w,
    navigator: w ? w.navigator : null,
    Notification: w && "Notification" in w ? (w.Notification as unknown as NotificationApi) : null,
    storage: defaultStorage(),
    now: () => Date.now(),
  };
}

/** A short, non-reversible fingerprint, so the endpoint itself is never stored. */
function fingerprint(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function sameKey(a: ArrayBuffer | null | undefined, key: string): boolean | null {
  if (!a || a.byteLength === 0) return null;
  return uint8ArrayToBase64Url(a) === key.replace(/=+$/, "");
}

/** One storefront's web push on this page. Most sites use the EYZFlowPush singleton instead. */
export class EYZFlowPushClient {
  readonly support: SupportInfo;
  private readonly api: PushApiClient;
  private config: Promise<PushConfig> | null = null;
  private registration: Promise<ServiceWorkerRegistration> | null = null;
  private prompt: { close: () => void } | null = null;
  private promptTimer: number | null = null;
  private previewing = false;
  private destroyed = false;
  private lastState: ViewerPushState | null = null;
  /** The permission last seen, to notice when the viewer changes it in the browser's own site settings. */
  private seenPermission: NotificationPermission | "unsupported" = "default";
  /** enable() is waiting for the browser's answer: it registers itself, so a change seen meanwhile is its own. */
  private enabling = false;
  /** The consent answer of an enable() the browser didn't grant, kept for an allow given by hand later on this page. */
  private pendingConsent: boolean | undefined = undefined;
  private queue: Promise<void> = Promise.resolve();
  private readonly removeListeners: Array<() => void> = [];
  private readonly opens: OpenReporter;

  constructor(
    readonly options: EYZFlowPushOptions,
    private readonly env: PushEnv = browserEnv(),
  ) {
    if (!options || !options.storefrontId) throw new EYZFlowPushError("not_initialized", "storefrontId is required.");
    if (typeof options.accessToken !== "function") throw new EYZFlowPushError("not_initialized", "accessToken must be a function.");
    this.support = env.support ?? detectSupport();
    this.api = new PushApiClient({
      storefrontId: options.storefrontId,
      apiBaseUrl: options.apiBaseUrl,
      accessToken: options.accessToken,
      deviceId: () => options.deviceId ?? getDeviceId(env.storage),
      fetch: env.fetch,
    });
    this.opens = new OpenReporter({
      send: (ref) => this.api.reportOpen(ref),
      signedIn: () => this.api.hasAccessToken(),
      load: () => (this.env.storage ? this.env.storage.getItem(this.key("opens")) : undefined),
      save: (value) => this.write("opens", value),
      now: () => this.env.now(),
      setTimer: (run, ms) => (this.env.window ? this.env.window.setTimeout(run, ms) : setTimeout(run, ms)),
      clearTimer: (handle) => {
        if (this.env.window) this.env.window.clearTimeout(handle as number);
        else clearTimeout(handle as ReturnType<typeof setTimeout>);
      },
      onError: (error) => this.report(error),
    });
  }

  /** Listens for clicks from the service worker, syncs a granted subscription, and plans the soft prompt. */
  async start(): Promise<EYZFlowPushState> {
    this.takeOpenFromAddress();
    void this.opens.flush();
    const previewToken = this.previewToken();
    if (previewToken) void this.startPreview(previewToken).catch((error) => this.report(error));
    if (this.support.supported) {
      this.listen();
      this.watchPermission();
      if (this.permission() === "granted") await this.sync().catch((error) => this.report(error));
      else if (!previewToken) void this.planPrompt().catch((error) => this.report(error));
    }
    return this.getState();
  }

  /** Stops listening and closes the prompt. */
  destroy(): void {
    this.destroyed = true;
    this.cancelPrompt();
    this.opens.stop();
    while (this.removeListeners.length) this.removeListeners.pop()?.();
  }

  permission(): NotificationPermission | "unsupported" {
    if (!this.support.supported || !this.env.Notification) return "unsupported";
    return this.env.Notification.permission;
  }

  /**
   * Asks the browser for permission, subscribes and registers this device. Call it straight from a click (a "Turn on
   * notifications" button): the browser only shows its prompt for a user's click. `marketingOptIn` is the viewer's
   * answer to campaigns; leave it out to keep their earlier answer.
   */
  enable(options: { marketingOptIn?: boolean } = {}): Promise<EYZFlowPushState> {
    if (!this.support.supported || !this.env.Notification) {
      return Promise.reject(new EYZFlowPushError("unsupported", `Web push is not available here (${this.support.reason}).`));
    }
    // Nothing may be awaited before this call, or the browser no longer sees the user's click.
    const asked = this.requestPermission();
    this.enabling = true;
    this.cancelPrompt();
    return (async () => {
      let permission: NotificationPermission;
      try {
        permission = await asked;
      } finally {
        this.enabling = false;
        this.seenPermission = this.permission();
      }
      if (permission !== "granted") {
        // Chrome's quiet prompt (the bell in the address bar) or the site settings may still allow it later.
        this.pendingConsent = options.marketingOptIn;
        if (permission === "denied") throw new EYZFlowPushError("permission_denied", "The viewer blocked notifications.");
        throw new EYZFlowPushError("permission_dismissed", "The viewer closed the browser prompt.");
      }
      this.pendingConsent = undefined;
      await this.subscribeAndRegister({ force: true, marketingOptIn: options.marketingOptIn });
      return this.getState();
    })();
  }

  /**
   * Makes sure the backend has this browser's current subscription for the signed-in viewer: subscribes again when
   * the storefront's key changed, and registers when the subscription is new or changed, or when the backend has no
   * token for this viewer on this device (another viewer signed in, or the backend dropped it). `force` registers
   * even when nothing changed.
   */
  async sync(options: { force?: boolean } = {}): Promise<EYZFlowPushState> {
    // A viewer may just have signed in: opens waiting for one go out now.
    void this.opens.flush();
    let known: ViewerPushState | null = null;
    if (this.permission() === "granted" && (await this.api.hasAccessToken())) {
      known = await this.subscribeAndRegister({ force: options.force === true });
    }
    return this.stateWith(known);
  }

  /** Records the viewer's answer to "Get news and offers as notifications?". Registers first when needed. */
  async setConsent(marketingOptIn: boolean): Promise<EYZFlowPushState> {
    try {
      this.lastState = await this.api.setConsent(marketingOptIn);
    } catch (error) {
      if (!(error instanceof EYZFlowPushError) || error.code !== "no_push_token" || this.permission() !== "granted") throw error;
      await this.subscribeAndRegister({ force: true, marketingOptIn });
    }
    return this.getState();
  }

  /** What the browser and the backend know right now. */
  getState(): Promise<EYZFlowPushState> {
    return this.stateWith(null);
  }

  /** getState, reusing the backend's answer when this call already has a fresh one. */
  private async stateWith(known: ViewerPushState | null): Promise<EYZFlowPushState> {
    const permission = this.permission();
    const signedIn = await this.api.hasAccessToken().catch(() => false);
    let subscribed = false;
    let configured: boolean | null = null;
    let registered: boolean | null = null;
    let marketingOptIn: boolean | null = null;
    if (this.support.supported) {
      const registration = await this.existingRegistration();
      subscribed = !!(await registration?.pushManager.getSubscription().catch(() => null));
      configured = await this.getConfig()
        .then((config) => !!config.web_push_public_key)
        .catch(() => null);
      if (signedIn) {
        try {
          this.lastState = known ?? (await this.api.getState());
        } catch (error) {
          this.report(error);
          this.lastState = null;
        }
        registered = this.lastState?.registered ?? null;
        marketingOptIn = this.lastState?.marketing_opt_in ?? null;
      }
    }
    return {
      supported: this.support.supported,
      unsupportedReason: this.support.reason,
      permission,
      subscribed,
      signedIn,
      registered,
      marketingOptIn,
      configured,
    };
  }

  /** Turns notifications off on this device: unsubscribes the browser and removes the token from the backend. */
  async disable(): Promise<EYZFlowPushState> {
    this.cancelPrompt();
    const registration = await this.existingRegistration();
    const subscription = await registration?.pushManager.getSubscription().catch(() => null);
    if (subscription) await subscription.unsubscribe().catch(() => false);
    this.forget();
    try {
      await this.api.remove();
    } catch (error) {
      if (!(error instanceof EYZFlowPushError && error.code === "not_signed_in")) throw error;
    }
    this.lastState = null;
    return this.getState();
  }

  /**
   * Removes this device's token for the viewer who is signing out. Call it while their access token still works.
   * The browser stays subscribed, so the next viewer to sign in is registered by the next sync() or init().
   */
  async signOut(): Promise<void> {
    this.cancelPrompt();
    this.forget();
    this.lastState = null;
    await this.api.remove();
  }

  /**
   * Shows the soft prompt if it makes sense now: supported, permission not asked yet, a viewer signed in and the
   * storefront set up. Respects "Not now" unless `force`. Uses the dashboard's texts, colours and style. Resolves
   * whether it was shown.
   */
  async showPrompt(options: { force?: boolean } = {}): Promise<boolean> {
    const promptOptions = this.options.prompt;
    if (promptOptions === false || this.prompt || this.previewing) return false;
    if (!this.support.supported || this.permission() !== "default") return false;
    if (!options.force && this.snoozed()) return false;
    if (!(await this.api.hasAccessToken())) return false;
    const config = await this.getConfig().catch((error) => {
      this.report(error);
      return null;
    });
    if (!config?.web_push_public_key) return false;
    const doc = this.env.window?.document;
    if (!doc || this.prompt || this.previewing || this.destroyed || this.permission() !== "default") return false;
    this.present(doc, this.resolve(config.prompt_by_platform?.web ?? null), false);
    return true;
  }

  /**
   * Tells the library an app moment happened, e.g. "first_play". When the prompt's trigger is "moment" with this
   * name, shows the prompt as showPrompt() would. Resolves whether it was shown.
   */
  async promptMoment(name: string): Promise<boolean> {
    if (typeof name !== "string" || !name.trim() || this.options.prompt === false || this.previewing) return false;
    if (!this.support.supported || this.permission() !== "default") return false;
    const config = await this.getConfig().catch(() => null);
    const settings = this.resolve(config?.prompt_by_platform?.web ?? null);
    if (!settings.automatic || settings.trigger !== "moment" || settings.moment !== name.trim()) return false;
    return this.showPrompt();
  }

  /** The prompt as code options, these dashboard settings and the defaults make it. */
  private resolve(dashboard: DashboardPrompt | null): ResolvedPrompt {
    const prompt = this.options.prompt;
    return resolvePrompt(prompt === false ? undefined : prompt, dashboard, this.promptLocale());
  }

  /** The prompt's language: the `locale` option, else the page's lang, else the browser's. */
  private promptLocale(): string {
    if (this.options.locale) return this.options.locale;
    const lang = this.env.window?.document?.documentElement?.lang;
    if (lang) return lang;
    return this.env.navigator?.language || "en";
  }

  /** Plans the automatic prompt from the code options and the dashboard settings. */
  private async planPrompt(): Promise<void> {
    if (this.options.prompt === false || this.permission() !== "default") return;
    const startedAt = this.env.now();
    // Without push-config the code options and defaults still apply; showPrompt then reports the failure.
    const config = await this.getConfig().catch(() => null);
    if (this.destroyed || this.previewing) return;
    const settings = this.resolve(config?.prompt_by_platform?.web ?? null);
    if (!settings.automatic || settings.trigger !== "delay") return;
    // The delay counts from init, not from when push-config arrived.
    const delay = Math.max(0, settings.delayMs - Math.max(0, this.env.now() - startedAt));
    const run = () => {
      this.promptTimer = null;
      void this.showPrompt().catch((error) => this.report(error));
    };
    this.promptTimer = this.env.window ? this.env.window.setTimeout(run, delay) : (setTimeout(run, delay) as unknown as number);
  }

  /** The token of a dashboard preview link in the page's address, if any. */
  private previewToken(): string | null {
    const href = this.env.window?.location?.href;
    if (!href) return null;
    try {
      const token = new URL(href).searchParams.get(PROMPT_PREVIEW_PARAM);
      return token && token.trim() ? token.trim() : null;
    } catch {
      return null;
    }
  }

  /**
   * A preview link: shows the draft at once, whatever the sign-in, permission or "Not now". Its buttons only close
   * it. A wrong or expired token shows nothing.
   */
  private async startPreview(token: string): Promise<void> {
    if (this.options.prompt === false) return;
    const preview = await this.api.getPromptPreview(token);
    const doc = this.env.window?.document;
    if (!preview || !doc || this.destroyed) return;
    this.previewing = true;
    this.cancelPrompt();
    this.present(doc, this.resolve(preview.prompt_by_platform?.web ?? null), true);
  }

  /** Draws the prompt: the site's block when the style says so and it draws one, else the standard popup. */
  private present(doc: Document, settings: ResolvedPrompt, preview: boolean): void {
    const handlers: SoftPromptHandlers = preview
      ? {
          onAllow: () => {
            this.prompt = null;
          },
          onLater: () => {
            this.prompt = null;
          },
        }
      : {
          onAllow: () => {
            this.prompt = null;
            this.enable({ marketingOptIn: settings.asksConsent ? true : undefined }).catch((error) => {
              if (error instanceof EYZFlowPushError && error.code === "permission_dismissed") this.snooze(settings.snoozeDays);
              this.report(error);
            });
          },
          onLater: () => {
            this.prompt = null;
            this.snooze(settings.snoozeDays);
          },
        };
    if (settings.style === "block" && settings.block && this.options.renderPrompt && this.renderBlock(settings.block, handlers, preview)) return;
    this.prompt = showSoftPrompt(doc, { texts: settings.texts, colors: settings.colors, position: settings.position }, handlers);
  }

  /** Hands the block to the site's renderPrompt. False when it declined or failed, so the popup is drawn instead. */
  private renderBlock(block: PromptBlock, handlers: SoftPromptHandlers, preview: boolean): boolean {
    let done = false;
    let cleanup: (() => void) | null = null;
    const runCleanup = () => {
      try {
        cleanup?.();
      } catch (error) {
        this.report(error);
      }
    };
    const marker = {
      close: () => {
        if (done) return;
        done = true;
        runCleanup();
      },
    };
    const answer = (handler: () => void) => () => {
      if (done || this.prompt !== marker) return;
      done = true;
      // allow() runs inside the site's click: the handler asks the browser before anything else happens.
      handler();
      if (this.prompt === marker) this.prompt = null;
      runCleanup();
    };
    this.prompt = marker;
    let result: PromptRenderResult;
    try {
      result = this.options.renderPrompt?.({ block, locale: this.promptLocale(), allow: answer(handlers.onAllow), later: answer(handlers.onLater), preview });
    } catch (error) {
      this.report(error);
      result = false;
    }
    if (result === false) {
      done = true;
      if (this.prompt === marker) this.prompt = null;
      return false;
    }
    if (typeof result === "function") {
      cleanup = result;
      // The viewer may have answered while it was drawn.
      if (done) runCleanup();
    }
    return true;
  }

  /**
   * Notices a permission the viewer changed outside our prompt (Chrome's quiet prompt, the site settings) and
   * registers at once when it became granted, with no reload. The Permissions API tells most browsers' changes;
   * coming back to the tab catches the rest.
   */
  private watchPermission(): void {
    this.seenPermission = this.permission();
    const check = () => {
      void this.permissionMaybeChanged().catch((error) => this.report(error));
    };
    const permissions = this.env.navigator?.permissions;
    if (permissions && typeof permissions.query === "function") {
      permissions.query({ name: "notifications" }).then(
        (status) => {
          if (this.destroyed || typeof status?.addEventListener !== "function") return;
          status.addEventListener("change", check);
          this.removeListeners.push(() => status.removeEventListener("change", check));
        },
        () => undefined,
      );
    }
    const w = this.env.window;
    if (w && typeof w.addEventListener === "function") {
      w.addEventListener("focus", check);
      this.removeListeners.push(() => w.removeEventListener("focus", check));
      const doc = w.document;
      if (doc) {
        doc.addEventListener("visibilitychange", check);
        this.removeListeners.push(() => doc.removeEventListener("visibilitychange", check));
      }
    }
  }

  private async permissionMaybeChanged(): Promise<void> {
    if (this.destroyed || this.enabling) return;
    const permission = this.permission();
    if (permission === this.seenPermission) return;
    this.seenPermission = permission;
    if (permission === "default" || permission === "unsupported") return;
    // Answered elsewhere: our popup has nothing left to ask. A preview stays, it never asks.
    if (!this.previewing) this.cancelPrompt();
    if (permission !== "granted" || !(await this.api.hasAccessToken())) return;
    const marketingOptIn = this.pendingConsent;
    this.pendingConsent = undefined;
    await this.subscribeAndRegister({ force: true, marketingOptIn });
  }

  private cancelPrompt(): void {
    if (this.promptTimer !== null) {
      if (this.env.window) this.env.window.clearTimeout(this.promptTimer);
      else clearTimeout(this.promptTimer);
      this.promptTimer = null;
    }
    this.prompt?.close();
    this.prompt = null;
  }

  private key(name: string): string {
    return `eyzflow.push.${this.options.storefrontId}.${name}`;
  }

  private read(name: string): string | null {
    try {
      return this.env.storage?.getItem(this.key(name)) ?? null;
    } catch {
      return null;
    }
  }

  private write(name: string, value: string | null): void {
    try {
      if (value === null) this.env.storage?.removeItem(this.key(name));
      else this.env.storage?.setItem(this.key(name), value);
    } catch {
      // Storage blocked: the library works, it just registers again next time.
    }
  }

  private snoozed(): boolean {
    const until = Number(this.read("snoozedUntil"));
    return Number.isFinite(until) && until > this.env.now();
  }

  private snooze(days: number): void {
    this.write("snoozedUntil", String(this.env.now() + days * DAY_MS));
  }

  private forget(): void {
    this.write("registered", null);
  }

  private getConfig(): Promise<PushConfig> {
    if (!this.config) {
      this.config = this.api.getConfig();
      this.config.catch(() => {
        this.config = null;
      });
    }
    return this.config;
  }

  private requestPermission(): Promise<NotificationPermission> {
    const api = this.env.Notification as NotificationApi;
    return new Promise((resolve) => {
      // Older Safari takes a callback and returns nothing.
      const result = api.requestPermission(resolve);
      if (result && typeof result.then === "function") result.then(resolve, () => resolve(api.permission));
    });
  }

  private async existingRegistration(): Promise<ServiceWorkerRegistration | null> {
    if (this.registration) return this.registration.catch(() => null);
    const container = this.env.navigator?.serviceWorker;
    if (!container) return null;
    const scope = this.scopeUrl();
    const found = await container.getRegistration(scope).catch(() => undefined);
    return found ?? null;
  }

  private scopeUrl(): string {
    return this.options.serviceWorkerScope ?? "/";
  }

  private async serviceWorker(): Promise<ServiceWorkerRegistration> {
    const container = this.env.navigator?.serviceWorker;
    if (!container) throw new EYZFlowPushError("unsupported", "Service workers are not available here.");
    if (!this.registration) {
      this.registration = (async () => {
        let registration: ServiceWorkerRegistration;
        try {
          registration = await container.register(this.options.serviceWorkerPath ?? DEFAULT_SERVICE_WORKER_PATH, { scope: this.scopeUrl() });
        } catch (error) {
          throw new EYZFlowPushError("service_worker_failed", `The service worker could not be registered: ${(error as Error)?.message ?? error}`);
        }
        await waitUntilActive(registration);
        return registration;
      })();
      this.registration.catch(() => {
        this.registration = null;
      });
    }
    return this.registration;
  }

  /**
   * One subscribe-and-register at a time, so a click and a background sync never subscribe twice. Resolves what the
   * backend said about this viewer on this device.
   */
  private subscribeAndRegister(options: { force: boolean; marketingOptIn?: boolean }): Promise<ViewerPushState> {
    const run = this.queue.then(() => this.subscribeAndRegisterNow(options));
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async subscribeAndRegisterNow(options: { force: boolean; marketingOptIn?: boolean }): Promise<ViewerPushState> {
    if (!(await this.api.hasAccessToken())) {
      throw new EYZFlowPushError("not_signed_in", "No viewer is signed in: push needs a viewer access token.");
    }
    const config = await this.getConfig();
    const key = config.web_push_public_key;
    if (!key) throw new EYZFlowPushError("push_not_configured", "This storefront has no Web Push set up.");

    const registration = await this.serviceWorker();
    let subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      const matches = sameKey(subscription.options?.applicationServerKey, key) ?? (this.read("vapidKey") ? this.read("vapidKey") === key : true);
      if (!matches) {
        // The storefront has a new key pair: the old subscription no longer receives anything.
        await subscription.unsubscribe().catch(() => false);
        subscription = null;
        this.forget();
      }
    }
    if (!subscription) {
      try {
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToUint8Array(key) });
      } catch (error) {
        throw new EYZFlowPushError("subscribe_failed", `The browser refused the subscription: ${(error as Error)?.message ?? error}`);
      }
    }
    const json = subscription.toJSON();
    const print = fingerprint(`${json.endpoint ?? ""}|${key}`);
    let state: ViewerPushState | null = null;
    if (!options.force && options.marketingOptIn === undefined && this.read("registered") === print) {
      // The local note only says this browser registered this subscription once, not for whom. The backend knows
      // whether the signed-in viewer has this device; asked once per call, so a backend that keeps saying no is no loop.
      state = await this.api.getState();
    }
    if (!state?.registered) {
      // No consent is sent unless the viewer just gave one: a new viewer never inherits an earlier viewer's answer.
      const body = buildWebPushBody(json, { locale: this.options.locale, marketingOptIn: options.marketingOptIn });
      state = await this.api.register(body);
      this.write("registered", print);
    }
    this.lastState = state;
    this.write("vapidKey", key);
    return state;
  }

  private listen(): void {
    const container = this.env.navigator?.serviceWorker;
    if (!container || typeof container.addEventListener !== "function") return;
    const onMessage = (event: MessageEvent) => {
      if (isOpenMessage(event.data)) {
        const data = event.data.data && typeof event.data.data === "object" ? event.data.data : {};
        // A worker older than this library sends no journey ids in the message; they are in its data either way.
        const ref = pushRefFrom({
          campaign_id: event.data.campaignId ?? data.campaign_id,
          journey_id: event.data.journeyId ?? data.journey_id,
          journey_step_id: event.data.journeyStepId ?? data.journey_step_id,
        });
        const open: PushOpenEvent = {
          campaignId: ref && "campaign_id" in ref ? ref.campaign_id : null,
          journeyId: ref && "journey_id" in ref ? ref.journey_id : null,
          journeyStepId: ref && "journey_step_id" in ref ? ref.journey_step_id : null,
          link: event.data.link ?? null,
          data,
        };
        try {
          this.options.onOpen?.(open);
        } catch (error) {
          this.report(error);
        }
        void this.opens.record(ref);
      } else if (isSubscriptionChangeMessage(event.data)) {
        void this.sync().catch((error) => this.report(error));
      }
    };
    container.addEventListener("message", onMessage);
    this.removeListeners.push(() => container.removeEventListener("message", onMessage));
    if (typeof container.startMessages === "function") container.startMessages();
    this.sayReady(container);
  }

  /**
   * A click that opened this page left the push's ids in the address (eyz_push_campaign, eyz_push_journey,
   * eyz_push_step): keeps the open for reporting and takes the parameters out of the address bar.
   */
  private takeOpenFromAddress(): void {
    const w = this.env.window;
    if (!w) return;
    try {
      const { ref, found, url } = readOpenParams(w.location.href);
      if (!found) return;
      w.history.replaceState(w.history.state, "", url);
      void this.opens.record(ref);
    } catch {
      // No usable address or history: nothing to take.
    }
  }

  /** Tells the worker this page listens, so a click that opened the page is handed over. */
  private sayReady(container: ServiceWorkerContainer): void {
    const ready = { type: READY_MESSAGE };
    try {
      if (container.controller) {
        container.controller.postMessage(ready);
        return;
      }
    } catch {
      // Fall back to the registration's worker.
    }
    void container
      .getRegistration(this.scopeUrl())
      .then((registration) => registration?.active?.postMessage(ready))
      .catch(() => undefined);
  }

  private report(error: unknown): void {
    const wrapped = error instanceof EYZFlowPushError ? error : new EYZFlowPushError("http", String((error as Error)?.message ?? error));
    try {
      this.options.onError?.(wrapped);
    } catch {
      // The app's handler failed; nothing more to do.
    }
  }
}

function waitUntilActive(registration: ServiceWorkerRegistration): Promise<void> {
  if (registration.active) return Promise.resolve();
  const worker = registration.installing ?? registration.waiting;
  if (!worker) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onChange = () => {
      if (worker.state === "activated") {
        worker.removeEventListener("statechange", onChange);
        resolve();
      } else if (worker.state === "redundant") {
        worker.removeEventListener("statechange", onChange);
        reject(new EYZFlowPushError("service_worker_failed", "The service worker failed to install."));
      }
    };
    worker.addEventListener("statechange", onChange);
  });
}
