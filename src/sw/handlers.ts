import { OPEN_MESSAGE, SUBSCRIPTION_CHANGE_MESSAGE, pushRefFrom, withOpenParams, type OpenMessage, type PushData } from "../messages";

/** The worker's own settings, set on self.EYZFlowPushSW before importScripts or as ?icon=&badge= on the worker URL. */
export interface WorkerSettings {
  /** Small icon shown next to the notification. */
  icon?: string;
  /** Monochrome badge (Android). */
  badge?: string;
  /** Title when a push comes without one. Default the site's host name. */
  defaultTitle?: string;
  /** Open the link on click (default true). false: only focus or open the site and tell its pages. */
  openLinks?: boolean;
}

export interface PushPayload {
  title: string;
  body: string;
  image: string | null;
  data: PushData;
}

/** The parts of a service worker's scope the handlers use, so tests can pass their own. */
export interface WorkerScope {
  registration: {
    scope: string;
    showNotification(title: string, options?: NotificationOptions & { image?: string }): Promise<void>;
  };
  clients: {
    matchAll(options?: { type?: "window" | "worker" | "sharedworker" | "all"; includeUncontrolled?: boolean }): Promise<ReadonlyArray<WorkerClient>>;
    openWindow(url: string): Promise<WorkerClient | null>;
  };
  /** Keeps a click for the window it opened until that page says it is ready. Without it such a click is not told. */
  pending?: PendingOpenStore;
  /** Default Date.now. */
  now?: () => number;
}

/** A click waiting for the page it opened. */
export interface PendingOpen {
  message: OpenMessage;
  /** The URL the click opened. */
  target: string;
  /** When the click happened (ms). */
  at: number;
}

/** Where the worker keeps the one click waiting for its page. take() hands it out once. */
export interface PendingOpenStore {
  put(value: PendingOpen): Promise<void>;
  take(): Promise<PendingOpen | null>;
  clear(): Promise<void>;
}

/** How long a click waits for the page it opened. A page that asks later is a later visit, not the click. */
export const PENDING_OPEN_TTL_MS = 2 * 60 * 1000;

const PENDING_CACHE = "eyzflow-push";

/** The parts of the Cache API the store uses. */
export interface CacheStorageLike {
  open(name: string): Promise<{
    put(request: string, response: Response): Promise<void>;
    match(request: string): Promise<Response | undefined>;
    delete(request: string): Promise<boolean>;
  }>;
}

/**
 * Keeps the waiting click in memory and, when the Cache API is there, in the worker's cache as well: the browser may
 * stop the worker between opening the window and the page loading. Calls run one after another, so two pages that ask
 * at once never both get the click.
 */
export function pendingOpenStore(scopeUrl: string, caches?: CacheStorageLike | null): PendingOpenStore {
  let memory: PendingOpen | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const key = new URL("__eyzflow-push/pending-open", scopeUrl).href;
  const cache = () => (caches ? caches.open(PENDING_CACHE).catch(() => null) : Promise.resolve(null));
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    put: (value) =>
      serial(async () => {
        memory = value;
        const store = await cache();
        await store?.put(key, new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } })).catch(() => undefined);
      }),
    take: () =>
      serial(async () => {
        let value = memory;
        memory = null;
        const store = await cache();
        if (!value && store) {
          const stored = await store.match(key).catch(() => undefined);
          value = stored ? ((await stored.json().catch(() => null)) as PendingOpen | null) : null;
        }
        await store?.delete(key).catch(() => false);
        return value;
      }),
    clear: () =>
      serial(async () => {
        memory = null;
        const store = await cache();
        await store?.delete(key).catch(() => false);
      }),
  };
}

export interface WorkerClient {
  url: string;
  postMessage(message: unknown): void;
  focus?: () => Promise<unknown>;
  navigate?: (url: string) => Promise<unknown>;
}

interface ExtendableLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface PushEventLike extends ExtendableLike {
  data: { json(): unknown; text(): string } | null;
}

export interface NotificationClickLike extends ExtendableLike {
  notification: { data?: unknown; close(): void };
  action?: string;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/**
 * Reads the backend's Web Push payload, { title, body, image, data: { campaign_id | journey_id + journey_step_id, link } }. A payload that is not JSON
 * becomes the body, so the browser still has something to show.
 */
export function parsePushPayload(data: PushEventLike["data"], settings: WorkerSettings, scope: string): PushPayload {
  let raw: Record<string, unknown> = {};
  if (data) {
    try {
      const parsed = data.json();
      if (parsed && typeof parsed === "object") raw = parsed as Record<string, unknown>;
    } catch {
      try {
        raw = { body: data.text() };
      } catch {
        raw = {};
      }
    }
  }
  const fallbackTitle = settings.defaultTitle ?? hostOf(scope);
  const rawData = raw.data && typeof raw.data === "object" ? (raw.data as PushData) : {};
  return {
    title: str(raw.title) ?? fallbackTitle,
    body: typeof raw.body === "string" ? raw.body : "",
    image: str(raw.image),
    data: { ...rawData },
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** push: shows the notification. */
export function handlePush(event: PushEventLike, scope: WorkerScope, settings: WorkerSettings = {}): Promise<void> {
  const payload = parsePushPayload(event.data, settings, scope.registration.scope);
  const options: NotificationOptions & { image?: string } = { body: payload.body, data: payload.data };
  if (payload.image) options.image = payload.image;
  if (settings.icon) options.icon = settings.icon;
  if (settings.badge) options.badge = settings.badge;
  const ref = pushRefFrom(payload.data);
  if (ref) options.tag = "campaign_id" in ref ? `eyzflow-${ref.campaign_id}` : `eyzflow-${ref.journey_id}-${ref.journey_step_id}`;
  const shown = scope.registration.showNotification(payload.title, options);
  event.waitUntil(shown);
  return shown;
}

/**
 * Where a click goes: an http(s) link as it is, a relative link against the site, anything else (an app's own link,
 * no link) the site's start page.
 */
export function targetUrl(link: string | null, scope: string): string {
  if (link) {
    try {
      const url = new URL(link, scope);
      if (url.protocol === "https:" || url.protocol === "http:") return url.href;
    } catch {
      // Not a URL: fall through to the site.
    }
  }
  return scope;
}

function sameUrl(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname && x.search === y.search;
  } catch {
    return a === b;
  }
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/**
 * notificationclick: focuses a tab already showing the link or opens it. A tab that was there is told at once, with
 * the site's other open pages, so EYZFlowPush's onOpen runs there. A page of the site opened by the click is told when
 * it says it is ready (handleReady), so onOpen runs there too, also when no tab of the site was open before. A link
 * to another site is not kept: the worker cannot talk to that page, so only the site's open pages hear of the click.
 * A page of the site that the click opens also gets the push's ids as eyz_push_campaign, or eyz_push_journey and
 * eyz_push_step, in its address, so the library there reports the open even when the hand-over does not happen.
 */
export function handleNotificationClick(event: NotificationClickLike, scope: WorkerScope, settings: WorkerSettings = {}): Promise<void> {
  event.notification.close();
  const data: PushData = event.notification.data && typeof event.notification.data === "object" ? (event.notification.data as PushData) : {};
  const link = str(data.link);
  const ref = pushRefFrom(data);
  const message: OpenMessage = {
    type: OPEN_MESSAGE,
    campaignId: ref && "campaign_id" in ref ? ref.campaign_id : null,
    journeyId: ref && "journey_id" in ref ? ref.journey_id : null,
    journeyStepId: ref && "journey_step_id" in ref ? ref.journey_step_id : null,
    link,
    data,
  };
  const root = scope.registration.scope;
  const target = settings.openLinks === false ? root : targetUrl(link, root);
  // Only the site's own pages run the library; another site never gets the ids.
  const opens = ref && sameOrigin(target, root) ? withOpenParams(target, ref) : target;
  const now = scope.now ?? Date.now;

  const done = (async () => {
    const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
    const site = windows.filter((client) => sameOrigin(client.url, root));
    const showing = windows.find((client) => sameUrl(client.url, target));
    let handedToNewPage = false;
    if (showing?.focus) {
      await showing.focus().catch(() => undefined);
    } else if (settings.openLinks === false && site[0]?.focus) {
      await site[0].focus().catch(() => undefined);
    } else {
      // Kept before the window opens, so a page that loads fast still finds it.
      const waits = !!scope.pending && sameOrigin(target, root);
      if (waits) await scope.pending?.put({ message, target: opens, at: now() }).catch(() => undefined);
      const opened = await scope.clients.openWindow(opens).catch(() => null);
      if (waits && opened) handedToNewPage = true;
      else if (waits) await scope.pending?.clear().catch(() => undefined);
    }
    // The new page gets the click itself; telling the old ones too would count it twice.
    if (handedToNewPage) return;
    for (const client of site) {
      try {
        client.postMessage(message);
      } catch {
        // A page that went away meanwhile.
      }
    }
  })();
  event.waitUntil(done);
  return done;
}

/**
 * A page of the site says it listens: hands it the click that opened it, once. A click older than
 * PENDING_OPEN_TTL_MS is dropped.
 */
export async function handleReady(source: WorkerClient | null | undefined, scope: WorkerScope): Promise<void> {
  if (!source || !scope.pending || !sameOrigin(source.url, scope.registration.scope)) return;
  const pending = await scope.pending.take();
  if (!pending) return;
  const now = (scope.now ?? Date.now)();
  if (now - pending.at > PENDING_OPEN_TTL_MS || now < pending.at) return;
  try {
    source.postMessage(pending.message);
  } catch {
    // The page went away meanwhile.
  }
}

/** pushsubscriptionchange: the browser replaced the subscription; open pages register the new one. */
export function handleSubscriptionChange(event: ExtendableLike, scope: WorkerScope): Promise<void> {
  const done = (async () => {
    const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (sameOrigin(client.url, scope.registration.scope)) client.postMessage({ type: SUBSCRIPTION_CHANGE_MESSAGE });
    }
  })();
  event.waitUntil(done);
  return done;
}

/** Settings from self.EYZFlowPushSW and the worker URL's query (?icon=&badge=&title=&openLinks=0). */
export function readSettings(global: { EYZFlowPushSW?: WorkerSettings }, workerUrl: string): WorkerSettings {
  const settings: WorkerSettings = { ...(global.EYZFlowPushSW ?? {}) };
  try {
    const query = new URL(workerUrl).searchParams;
    settings.icon ??= query.get("icon") ?? undefined;
    settings.badge ??= query.get("badge") ?? undefined;
    settings.defaultTitle ??= query.get("title") ?? undefined;
    if (settings.openLinks === undefined && query.get("openLinks") === "0") settings.openLinks = false;
  } catch {
    // No usable URL: defaults.
  }
  return settings;
}
