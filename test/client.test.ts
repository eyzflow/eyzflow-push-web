import { afterEach, describe, expect, it, vi } from "vitest";
import { createEYZFlowPush } from "../src/index";
import { EYZFlowPushClient, type EYZFlowPushOptions } from "../src/client";
import { EYZFlowPushError } from "../src/errors";
import { OPEN_MESSAGE, SUBSCRIPTION_CHANGE_MESSAGE, pushRefFrom, readOpenParams, withOpenParams } from "../src/messages";
import { PROMPT_HOST_ID } from "../src/prompt";
import type { PromptRenderContext } from "../src/client";
import { fakeBrowser } from "./fake-browser";
import { json, mockFetch, type Call } from "./helpers";
import { fakeKey } from "./helpers";

const KEY_A = fakeKey(1);
const KEY_B = fakeKey(2);

/** A small stand-in for the backend. Like the real one, it keeps each viewer's row for this device apart. */
function backend(options: { key?: string | null; status?: (call: Call) => Response | null; prompt?: unknown; preview?: unknown } = {}) {
  const viewers = new Map<string, { registered: boolean; optIn: boolean }>();
  const rowOf = (auth: string | undefined) => {
    const id = auth ?? "";
    let row = viewers.get(id);
    if (!row) {
      row = { registered: false, optIn: false };
      viewers.set(id, row);
    }
    return row;
  };
  const DEFAULT = "Bearer viewer-token";
  // `state.registered` and `state.optIn` are the default viewer's row.
  const state = {
    key: options.key === undefined ? KEY_A : options.key,
    get registered() {
      return rowOf(DEFAULT).registered;
    },
    set registered(value: boolean) {
      rowOf(DEFAULT).registered = value;
    },
    get optIn() {
      return rowOf(DEFAULT).optIn;
    },
    set optIn(value: boolean) {
      rowOf(DEFAULT).optIn = value;
    },
    viewer: (token: string) => rowOf(`Bearer ${token}`),
  };
  const mock = mockFetch((call) => {
    const forced = options.status?.(call);
    if (forced) return forced;
    const path = new URL(call.url).pathname;
    if (path.endsWith("/push-config")) return json(200, { web_push_public_key: state.key, fcm_enabled: false, prompt_by_platform: options.prompt ?? null });
    if (path.endsWith("/push-prompt-preview")) {
      if (options.preview && new URL(call.url).searchParams.get("token") === "good-token") return json(200, { prompt_by_platform: options.preview });
      return json(404, { code: "preview_not_found", message: "No preview." });
    }
    if (path.endsWith("/push-opens")) {
      if (!call.headers.Authorization) return json(401, { code: "unauthorized", message: "Sign in." });
      return new Response(null, { status: 204 });
    }
    const row = rowOf(call.headers.Authorization);
    if (path.endsWith("/push-token/consent")) {
      if (!row.registered) return json(404, { code: "no_push_token", message: "Register one first." });
      row.optIn = (call.body as { marketing_opt_in: boolean }).marketing_opt_in;
      return json(200, { registered: true, marketing_opt_in: row.optIn });
    }
    if (path.endsWith("/push-token")) {
      if (call.method === "PUT") {
        const body = call.body as { marketing_opt_in?: boolean };
        if (!row.registered) row.optIn = false;
        if (typeof body.marketing_opt_in === "boolean") row.optIn = body.marketing_opt_in;
        // The subscription moves to this viewer: the others lose this device.
        for (const other of viewers.values()) if (other !== row) other.registered = false;
        row.registered = true;
        return json(200, { registered: true, marketing_opt_in: row.optIn });
      }
      if (call.method === "DELETE") {
        row.registered = false;
        row.optIn = false;
        return new Response(null, { status: 204 });
      }
      return json(200, { registered: row.registered, marketing_opt_in: row.optIn });
    }
    return json(404, {});
  });
  return { state, ...mock };
}

function puts(calls: Call[]) {
  return calls.filter((c) => c.method === "PUT" && c.url.endsWith("/push-token"));
}

function setup(
  options: Partial<EYZFlowPushOptions> = {},
  browserOptions: Parameters<typeof fakeBrowser>[0] = {},
  backendOptions: Parameters<typeof backend>[0] = {},
) {
  const browser = fakeBrowser(browserOptions);
  const server = backend(backendOptions);
  browser.env.fetch = server.fetch;
  let token: string | null = "viewer-token";
  const client = new EYZFlowPushClient(
    { storefrontId: "sf-1", apiBaseUrl: "https://api.test", accessToken: async () => token, prompt: { auto: false }, ...options },
    browser.env,
  );
  return {
    client,
    browser,
    server,
    signOut: () => {
      token = null;
    },
    setToken: (value: string) => {
      token = value;
    },
  };
}

afterEach(() => {
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
});

describe("enable", () => {
  it("asks the browser in the same turn as the click, before any request", () => {
    const { client, browser, server } = setup();
    void client.enable();
    expect(browser.notification.requestPermission).toHaveBeenCalledTimes(1);
    expect(server.calls).toHaveLength(0);
  });

  it("subscribes with the storefront key and registers the subscription", async () => {
    const { client, browser, server } = setup({ locale: "de" });
    const state = await client.enable();
    expect(browser.serviceWorker.register).toHaveBeenCalledWith("/eyzflow-push-sw.js", { scope: "/" });
    const subscribeArgs = browser.pushManager.subscribe.mock.calls[0][0] as unknown as { userVisibleOnly: boolean; applicationServerKey: Uint8Array };
    expect(subscribeArgs.userVisibleOnly).toBe(true);
    expect(subscribeArgs.applicationServerKey).toBeInstanceOf(Uint8Array);
    expect(subscribeArgs.applicationServerKey).toHaveLength(65);
    const [put] = puts(server.calls);
    expect(put.headers["x-device-id"]).toBe("device-1");
    expect(put.body).toEqual({
      provider: "web_push",
      subscription: { endpoint: browser.pushManager.current?.endpoint, keys: { p256dh: `p256dh-${browser.pushManager.current?.endpoint}`, auth: "auth-secret" } },
      locale: "de",
      platform: "web",
    });
    expect(state).toMatchObject({ supported: true, permission: "granted", subscribed: true, registered: true, marketingOptIn: false, configured: true });
  });

  it("sends the consent answer when given", async () => {
    const { client, server } = setup();
    await client.enable({ marketingOptIn: true });
    expect(puts(server.calls)[0].body).toMatchObject({ marketing_opt_in: true });
  });

  it("stops when the viewer blocks or closes the browser prompt", async () => {
    const denied = setup({}, { answer: "denied" });
    await expect(denied.client.enable()).rejects.toMatchObject({ code: "permission_denied" });
    const closed = setup({}, { answer: "default" });
    await expect(closed.client.enable()).rejects.toMatchObject({ code: "permission_dismissed" });
    expect(denied.browser.pushManager.subscribe).not.toHaveBeenCalled();
    expect(denied.server.calls).toHaveLength(0);
  });

  it("registers nothing without an access token", async () => {
    const { client, browser, server, signOut } = setup();
    signOut();
    await expect(client.enable()).rejects.toMatchObject({ code: "not_signed_in" });
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
    expect(server.calls).toHaveLength(0);
  });

  it("reports a storefront without Web Push", async () => {
    const { client, browser } = setup({}, {}, { key: null });
    await expect(client.enable()).rejects.toMatchObject({ code: "push_not_configured" });
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled();
  });

  it("refuses in an unsupported browser", async () => {
    const browser = fakeBrowser();
    browser.env.support = { supported: false, reason: "ios_needs_home_screen", ios: true };
    const client = new EYZFlowPushClient({ storefrontId: "sf-1", accessToken: () => "t" }, browser.env);
    await expect(client.enable()).rejects.toMatchObject({ code: "unsupported" });
    expect(browser.notification.requestPermission).not.toHaveBeenCalled();
    await expect(client.getState()).resolves.toMatchObject({ supported: false, unsupportedReason: "ios_needs_home_screen", permission: "unsupported" });
  });
});

describe("sync", () => {
  it("does not register again when nothing changed", async () => {
    const { client, server } = setup();
    await client.enable();
    await client.sync();
    await client.sync();
    expect(puts(server.calls)).toHaveLength(1);
  });

  it("registers again when the subscription rotated", async () => {
    const { client, browser, server } = setup();
    await client.enable();
    const first = browser.pushManager.current?.endpoint;
    // The browser replaced the subscription (pushsubscriptionchange).
    browser.pushManager.current = null;
    await client.sync();
    const registered = puts(server.calls);
    expect(registered).toHaveLength(2);
    expect((registered[1].body as { subscription: { endpoint: string } }).subscription.endpoint).not.toBe(first);
    expect("marketing_opt_in" in (registered[1].body as object)).toBe(false);
  });

  it("subscribes again when the storefront's VAPID key changed", async () => {
    const { client, browser, server } = setup();
    await client.enable();
    const old = browser.pushManager.current;
    server.state.key = KEY_B;
    // A new page load: a new client reads the new key.
    const next = new EYZFlowPushClient({ storefrontId: "sf-1", apiBaseUrl: "https://api.test", accessToken: () => "viewer-token", prompt: false }, browser.env);
    await next.start();
    expect(old?.unsubscribe).toHaveBeenCalled();
    expect(browser.pushManager.subscribe).toHaveBeenCalledTimes(2);
    expect(browser.pushManager.current).not.toBe(old);
    expect(puts(server.calls)).toHaveLength(2);
    expect(browser.storage.data["eyzflow.push.sf-1.vapidKey"]).toBe(KEY_B);
  });

  it("keeps a subscription made with the same key", async () => {
    const { client, browser } = setup();
    await client.enable();
    const sub = browser.pushManager.current;
    await client.sync({ force: true });
    expect(sub?.unsubscribe).not.toHaveBeenCalled();
    expect(browser.pushManager.subscribe).toHaveBeenCalledTimes(1);
  });

  it("registers after a sign-in with force", async () => {
    const { client, server } = setup();
    await client.enable();
    await client.sync({ force: true });
    expect(puts(server.calls)).toHaveLength(2);
  });

  it("registers a different viewer on the same subscription without force (no signOut in between)", async () => {
    const { client, server, setToken } = setup({}, { permission: "granted" });
    await client.enable({ marketingOptIn: true });
    expect(puts(server.calls)).toHaveLength(1);
    // Viewer A's session ends without signOut(); viewer B signs in on the same browser.
    setToken("viewer-b");
    const state = await client.sync();
    const registered = puts(server.calls);
    expect(registered).toHaveLength(2);
    expect(registered[1].headers.Authorization).toBe("Bearer viewer-b");
    // B does not inherit A's consent.
    expect("marketing_opt_in" in (registered[1].body as object)).toBe(false);
    expect(server.state.viewer("viewer-b")).toEqual({ registered: true, optIn: false });
    expect(state).toMatchObject({ registered: true, marketingOptIn: false });
    // Nothing changed since: no more registering.
    await client.sync();
    expect(puts(server.calls)).toHaveLength(2);
  });

  it("registers again without force when the backend no longer has this device", async () => {
    const { client, server } = setup({}, { permission: "granted" });
    await client.start();
    expect(puts(server.calls)).toHaveLength(1);
    // The backend dropped the row (e.g. trimmed to the viewer's newest devices).
    server.state.registered = false;
    const state = await client.sync();
    expect(puts(server.calls)).toHaveLength(2);
    expect(state.registered).toBe(true);
  });

  it("does not loop when the backend keeps saying not registered", async () => {
    const { client, server } = setup(
      {},
      { permission: "granted" },
      { status: (call) => (call.method === "GET" && call.url.endsWith("/push-token") ? json(200, { registered: false, marketing_opt_in: false }) : null) },
    );
    await client.start();
    const before = puts(server.calls).length;
    // One register per sync, never a loop inside one call.
    await client.sync();
    expect(puts(server.calls).length - before).toBe(1);
    await client.sync();
    expect(puts(server.calls).length - before).toBe(2);
  });

  it("reports a refused token on the backend check and registers nothing", async () => {
    let refuse = false;
    const { client, server } = setup(
      {},
      { permission: "granted" },
      { status: (call) => (refuse && call.url.includes("/push-token") ? json(401, { message: "Unauthorized" }) : null) },
    );
    await client.start();
    const before = puts(server.calls).length;
    refuse = true;
    await expect(client.sync()).rejects.toMatchObject({ code: "auth", status: 401 });
    expect(puts(server.calls).length).toBe(before);
  });

  it("does nothing while signed out", async () => {
    const { client, server, signOut } = setup({}, { permission: "granted" });
    signOut();
    const state = await client.sync({ force: true });
    expect(server.calls.filter((c) => c.url.includes("push-token"))).toHaveLength(0);
    expect(state.signedIn).toBe(false);
  });

  it("start() syncs a granted permission and re-registers a rotated subscription", async () => {
    const { client, browser, server } = setup({}, { permission: "granted" });
    await client.start();
    expect(puts(server.calls)).toHaveLength(1);
    browser.post({ type: SUBSCRIPTION_CHANGE_MESSAGE });
    browser.pushManager.current = null;
    await client.sync();
    expect(puts(server.calls)).toHaveLength(2);
  });

  it("reports a 401 once and does not retry", async () => {
    const onError = vi.fn();
    const { client, server } = setup(
      { onError },
      { permission: "granted" },
      { status: (call) => (call.url.includes("push-token") ? json(401, { message: "Unauthorized" }) : null) },
    );
    await client.start();
    const authCalls = server.calls.filter((c) => c.url.includes("push-token"));
    // One PUT from the sync, one GET from the state the start returns; nothing repeated.
    expect(authCalls.map((c) => c.method)).toEqual(["PUT", "GET"]);
    expect(onError).toHaveBeenCalled();
    expect(onError.mock.calls.every(([e]) => e instanceof EYZFlowPushError && e.code === "auth")).toBe(true);
  });
});

describe("consent", () => {
  it("sends the answer", async () => {
    const { client, server } = setup();
    await client.enable();
    const state = await client.setConsent(true);
    expect(server.calls.at(-2)).toMatchObject({ method: "PUT", body: { marketing_opt_in: true } });
    expect(state.marketingOptIn).toBe(true);
    await client.setConsent(false);
    expect(server.state.optIn).toBe(false);
  });

  it("registers first on 404 no_push_token when permission is granted", async () => {
    const { client, browser, server } = setup({}, { permission: "granted" });
    const state = await client.setConsent(true);
    expect(browser.pushManager.subscribe).toHaveBeenCalled();
    expect(puts(server.calls)[0].body).toMatchObject({ marketing_opt_in: true });
    expect(state).toMatchObject({ registered: true, marketingOptIn: true });
  });

  it("passes no_push_token on without permission", async () => {
    const { client } = setup();
    await expect(client.setConsent(true)).rejects.toMatchObject({ code: "no_push_token", status: 404 });
  });
});

describe("disable and sign-out", () => {
  it("disable unsubscribes and deletes the token", async () => {
    const { client, browser, server } = setup();
    await client.enable();
    const sub = browser.pushManager.current;
    const state = await client.disable();
    expect(sub?.unsubscribe).toHaveBeenCalled();
    expect(server.calls.some((c) => c.method === "DELETE")).toBe(true);
    expect(state).toMatchObject({ subscribed: false, registered: false });
  });

  it("signOut deletes the token, keeps the browser subscription, and the next sync registers again", async () => {
    const { client, browser, server } = setup();
    await client.enable();
    const sub = browser.pushManager.current;
    await client.signOut();
    expect(server.calls.at(-1)).toMatchObject({ method: "DELETE" });
    expect(sub?.unsubscribe).not.toHaveBeenCalled();
    await client.sync();
    expect(puts(server.calls)).toHaveLength(2);
  });
});

describe("soft prompt", () => {
  it("shows, and Allow asks the browser from the click", async () => {
    const { client, browser, server } = setup({ prompt: {} });
    await expect(client.showPrompt()).resolves.toBe(true);
    const allow = document.getElementById(PROMPT_HOST_ID)?.shadowRoot?.querySelector(".allow") as HTMLButtonElement;
    allow.click();
    expect(browser.notification.requestPermission).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(puts(server.calls)).toHaveLength(1));
    // The prompt asked the marketing question, so Allow is a yes to it.
    expect(puts(server.calls)[0].body).toMatchObject({ marketing_opt_in: true });
  });

  it("leaves consent alone when the prompt does not ask it", async () => {
    const { client, server } = setup({ prompt: { asksConsent: false } });
    await client.showPrompt();
    (document.getElementById(PROMPT_HOST_ID)?.shadowRoot?.querySelector(".allow") as HTMLButtonElement).click();
    await vi.waitFor(() => expect(puts(server.calls)).toHaveLength(1));
    expect("marketing_opt_in" in (puts(server.calls)[0].body as object)).toBe(false);
  });

  it("Not now hides it for the snooze days", async () => {
    const { client, browser } = setup({ prompt: { snoozeDays: 7 } });
    await client.showPrompt();
    (document.getElementById(PROMPT_HOST_ID)?.shadowRoot?.querySelector(".later") as HTMLButtonElement).click();
    expect(browser.notification.requestPermission).not.toHaveBeenCalled();
    await expect(client.showPrompt()).resolves.toBe(false);
    browser.advance(6 * 24 * 60 * 60 * 1000);
    await expect(client.showPrompt()).resolves.toBe(false);
    await expect(client.showPrompt({ force: true })).resolves.toBe(true);
    document.body.innerHTML = "";
    const fresh = new EYZFlowPushClient(client.options, browser.env);
    browser.advance(2 * 24 * 60 * 60 * 1000);
    await expect(fresh.showPrompt()).resolves.toBe(true);
  });

  it("never shows when permission is denied, granted, signed out, off or not set up", async () => {
    await expect(setup({ prompt: {} }, { permission: "denied" }).client.showPrompt({ force: true })).resolves.toBe(false);
    await expect(setup({ prompt: {} }, { permission: "granted" }).client.showPrompt()).resolves.toBe(false);
    const signedOut = setup({ prompt: {} });
    signedOut.signOut();
    await expect(signedOut.client.showPrompt()).resolves.toBe(false);
    await expect(setup({ prompt: false }).client.showPrompt()).resolves.toBe(false);
    await expect(setup({ prompt: {} }, {}, { key: null }).client.showPrompt()).resolves.toBe(false);
    expect(document.getElementById(PROMPT_HOST_ID)).toBeNull();
  });

  it("appears by itself after the delay", async () => {
    vi.useFakeTimers();
    const { client } = setup({ prompt: { delayMs: 1000 } });
    await client.start();
    expect(document.getElementById(PROMPT_HOST_ID)).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(document.getElementById(PROMPT_HOST_ID)).not.toBeNull();
    client.destroy();
    expect(document.getElementById(PROMPT_HOST_ID)).toBeNull();
  });
});

describe("permission changed by hand", () => {
  const allowButton = () => document.getElementById(PROMPT_HOST_ID)?.shadowRoot?.querySelector(".allow") as HTMLButtonElement;
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("registers when the viewer allows in the site settings after Chrome's quiet prompt, keeping the popup's consent", async () => {
    const { client, browser, server } = setup({ prompt: { auto: false } }, { answer: "default" });
    await client.start();
    await client.showPrompt();
    allowButton().click();
    expect(browser.notification.requestPermission).toHaveBeenCalledTimes(1);
    await tick();
    expect(puts(server.calls)).toHaveLength(0);
    browser.setPermissionByHand("granted");
    await vi.waitFor(() => expect(puts(server.calls)).toHaveLength(1));
    expect(puts(server.calls)[0].body).toMatchObject({ marketing_opt_in: true });
    client.destroy();
  });

  it("registers without a consent answer when the prompt never asked", async () => {
    const { client, browser, server } = setup();
    await client.start();
    browser.setPermissionByHand("granted");
    await vi.waitFor(() => expect(puts(server.calls)).toHaveLength(1));
    expect("marketing_opt_in" in (puts(server.calls)[0].body as object)).toBe(false);
    client.destroy();
  });

  it("notices the change when the viewer comes back to the tab, without the Permissions API", async () => {
    const { client, browser, server } = setup();
    (browser.env.navigator as unknown as { permissions?: unknown }).permissions = undefined;
    await client.start();
    browser.notification.permission = "granted";
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(puts(server.calls)).toHaveLength(1));
    client.destroy();
  });

  it("closes the popup when the viewer blocks by hand, and registers nothing", async () => {
    const { client, browser, server } = setup({ prompt: { auto: false } });
    await client.start();
    await client.showPrompt();
    browser.setPermissionByHand("denied");
    await vi.waitFor(() => expect(document.getElementById(PROMPT_HOST_ID)).toBeNull());
    expect(puts(server.calls)).toHaveLength(0);
    client.destroy();
  });

  it("waits for a sign-in when nobody is signed in", async () => {
    const { client, browser, server, signOut } = setup();
    signOut();
    await client.start();
    browser.setPermissionByHand("granted");
    await tick();
    expect(puts(server.calls)).toHaveLength(0);
    client.destroy();
  });

  it("registers once for an ordinary Allow, even when the tab is focused again", async () => {
    const { client, server } = setup({ prompt: { auto: false } });
    await client.start();
    await client.showPrompt();
    allowButton().click();
    await vi.waitFor(() => expect(puts(server.calls)).toHaveLength(1));
    window.dispatchEvent(new Event("focus"));
    await tick();
    expect(puts(server.calls)).toHaveLength(1);
    client.destroy();
  });

  it("stops watching after destroy", async () => {
    const { client, browser, server } = setup();
    await client.start();
    client.destroy();
    browser.setPermissionByHand("granted");
    window.dispatchEvent(new Event("focus"));
    await tick();
    expect(puts(server.calls)).toHaveLength(0);
  });
});

const DAY = 24 * 60 * 60 * 1000;
const hostOf = () => document.getElementById(PROMPT_HOST_ID);
const promptButton = (name: "allow" | "later") => hostOf()?.shadowRoot?.querySelector(`.${name}`) as HTMLButtonElement;
const promptTitle = () => hostOf()?.shadowRoot?.querySelector("h2")?.textContent;
function web(settings: Record<string, unknown>) {
  return { web: settings, ios: null, android: null };
}
const BLOCK = { id: "b-1", template_key: "pp_01", block_group: "push_prompt", content: { de: { headline: "Hallo" } } };

describe("prompt settings from the dashboard", () => {
  it("uses the dashboard's texts for the page's language, its position and safe colours", async () => {
    const { client } = setup(
      { prompt: undefined, locale: "de-AT" },
      {},
      {
        prompt: web({
          trigger: "manual",
          position: "top-left",
          texts: { en: { title: "News?" }, de: { title: "Neuigkeiten?", allow: "Ja", later: "" } },
          colors: { accent: "#123456", border: "red}body{display:none" },
        }),
      },
    );
    await expect(client.showPrompt()).resolves.toBe(true);
    expect(promptTitle()).toBe("Neuigkeiten?");
    expect(promptButton("allow").textContent).toBe("Ja");
    expect(promptButton("later").textContent).toBe("Not now");
    const css = hostOf()?.shadowRoot?.querySelector("style")?.textContent ?? "";
    expect(css).toContain("--accent: #123456");
    expect(css).not.toContain("display:none");
    expect(css).toContain("top: 16px; left: 16px;");
  });

  it("lets code options win over the dashboard", async () => {
    const { client } = setup(
      { prompt: { texts: { title: "From code" }, asksConsent: true }, locale: "en" },
      {},
      { prompt: web({ trigger: "manual", texts: { en: { title: "From dashboard", body: "Dashboard body" } }, asks_consent: false }) },
    );
    await client.showPrompt();
    expect(promptTitle()).toBe("From code");
    expect(hostOf()?.shadowRoot?.querySelector("p")?.textContent).toBe("Dashboard body");
  });

  it("records consent and snoozes as the dashboard says", async () => {
    const { client, server, browser } = setup({ prompt: undefined }, {}, { prompt: web({ trigger: "manual", asks_consent: false, snooze_days: 3 }) });
    await client.showPrompt();
    promptButton("later").click();
    browser.advance(2 * DAY);
    await expect(client.showPrompt()).resolves.toBe(false);
    browser.advance(2 * DAY);
    await expect(client.showPrompt()).resolves.toBe(true);
    promptButton("allow").click();
    await vi.waitFor(() => expect(puts(server.calls)).toHaveLength(1));
    expect("marketing_opt_in" in (puts(server.calls)[0].body as object)).toBe(false);
  });

  it("waits the dashboard's delay, and shows nothing by itself when it is off or manual", async () => {
    vi.useFakeTimers();
    const delayed = setup({ prompt: undefined }, {}, { prompt: web({ trigger: "delay", delay_seconds: 10 }) });
    await delayed.client.start();
    await vi.advanceTimersByTimeAsync(9000);
    expect(hostOf()).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(hostOf()).not.toBeNull();
    delayed.client.destroy();

    for (const settings of [{ enabled: false }, { trigger: "manual" }]) {
      const { client } = setup({ prompt: undefined }, {}, { prompt: web(settings) });
      await client.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(hostOf()).toBeNull();
      await expect(client.showPrompt()).resolves.toBe(true);
      client.destroy();
    }
  });

  it("shows on the matching app moment only", async () => {
    vi.useFakeTimers();
    const { client } = setup({ prompt: undefined }, {}, { prompt: web({ trigger: "moment", moment: "first_play" }) });
    await client.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hostOf()).toBeNull();
    await expect(client.promptMoment("checkout")).resolves.toBe(false);
    expect(hostOf()).toBeNull();
    await expect(client.promptMoment("first_play")).resolves.toBe(true);
    expect(hostOf()).not.toBeNull();
  });

  it("takes a moment set in code, and ignores moments when the trigger is not moment", async () => {
    const coded = setup({ prompt: { trigger: "moment", moment: "signup_done" } });
    await expect(coded.client.promptMoment("signup_done")).resolves.toBe(true);
    document.body.innerHTML = "";
    const delayed = setup({ prompt: undefined }, {}, { prompt: web({ trigger: "delay", moment: "first_play" }) });
    await expect(delayed.client.promptMoment("first_play")).resolves.toBe(false);
    const off = setup({ prompt: false }, {}, { prompt: web({ trigger: "moment", moment: "first_play" }) });
    await expect(off.client.promptMoment("first_play")).resolves.toBe(false);
  });

  it("keeps the built-in behaviour when the team never saved settings", async () => {
    vi.useFakeTimers();
    const { client } = setup({ prompt: undefined });
    await client.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(promptTitle()).toBe("Get news and offers as notifications?");
  });
});

describe("custom block prompt", () => {
  const blockSettings = { prompt: web({ trigger: "manual", style: "block", block: BLOCK, snooze_days: 5 }) };

  it("hands the block to renderPrompt instead of drawing the popup; allow() registers with consent", async () => {
    const cleanup = vi.fn();
    let context: PromptRenderContext | null = null;
    const renderPrompt = vi.fn((c: PromptRenderContext) => {
      context = c;
      return cleanup;
    });
    const { client, browser, server } = setup({ prompt: undefined, renderPrompt, locale: "de" }, {}, blockSettings);
    await expect(client.showPrompt()).resolves.toBe(true);
    expect(hostOf()).toBeNull();
    expect(renderPrompt).toHaveBeenCalledTimes(1);
    const ctx = context as unknown as PromptRenderContext;
    expect(ctx.block).toMatchObject({ id: "b-1", template_key: "pp_01" });
    expect(ctx.locale).toBe("de");
    expect(ctx.preview).toBe(false);
    // A second showPrompt while the block is up does nothing.
    await expect(client.showPrompt()).resolves.toBe(false);
    ctx.allow();
    expect(browser.notification.requestPermission).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    ctx.allow();
    expect(browser.notification.requestPermission).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(puts(server.calls)).toHaveLength(1));
    expect(puts(server.calls)[0].body).toMatchObject({ marketing_opt_in: true });
  });

  it("later() snoozes for the dashboard's days", async () => {
    let ctx: PromptRenderContext | null = null;
    const { client, browser } = setup(
      {
        prompt: undefined,
        renderPrompt: (c) => {
          ctx = c;
        },
      },
      {},
      blockSettings,
    );
    await client.showPrompt();
    (ctx as unknown as PromptRenderContext).later();
    browser.advance(4 * DAY);
    await expect(client.showPrompt()).resolves.toBe(false);
    browser.advance(2 * DAY);
    await expect(client.showPrompt()).resolves.toBe(true);
  });

  it("falls back to the standard popup without renderPrompt, when it returns false or throws", async () => {
    const onError = vi.fn();
    const renderers = [
      undefined,
      () => false,
      () => {
        throw new Error("no template");
      },
    ];
    for (const renderPrompt of renderers) {
      const { client } = setup({ prompt: undefined, renderPrompt, onError }, {}, blockSettings);
      await expect(client.showPrompt()).resolves.toBe(true);
      expect(hostOf()).not.toBeNull();
      document.body.innerHTML = "";
    }
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("draws the popup when the dashboard has no block", async () => {
    const renderPrompt = vi.fn(() => true);
    const { client } = setup({ prompt: undefined, renderPrompt }, {}, { prompt: web({ trigger: "manual", style: "block", block: null }) });
    await client.showPrompt();
    expect(renderPrompt).not.toHaveBeenCalled();
    expect(hostOf()).not.toBeNull();
  });

  it("destroy closes the block", async () => {
    const cleanup = vi.fn();
    const { client } = setup({ prompt: undefined, renderPrompt: () => cleanup }, {}, blockSettings);
    await client.showPrompt();
    client.destroy();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});

describe("prompt preview links", () => {
  const draft = web({ trigger: "manual", enabled: false, texts: { en: { title: "Draft title" } } });

  it("shows the draft at once, signed out and after Not now, and its buttons only close it", async () => {
    window.history.replaceState(null, "", "/films?eyzflow_prompt_preview=good-token");
    const { client, browser, server, signOut } = setup({ prompt: undefined, locale: "en" }, {}, { preview: draft });
    signOut();
    browser.storage.setItem("eyzflow.push.sf-1.snoozedUntil", String(Date.UTC(2030, 0, 1)));
    const before = { ...browser.storage.data };
    await client.start();
    await vi.waitFor(() => expect(hostOf()).not.toBeNull());
    expect(promptTitle()).toBe("Draft title");
    promptButton("allow").click();
    expect(hostOf()).toBeNull();
    expect(browser.notification.requestPermission).not.toHaveBeenCalled();
    expect(puts(server.calls)).toHaveLength(0);
    expect(browser.storage.data).toEqual(before);
    // The link stays in the address, so a reload shows it again.
    expect(window.location.search).toBe("?eyzflow_prompt_preview=good-token");
  });

  it("Not now and Escape only close it too, even with permission already granted", async () => {
    window.history.replaceState(null, "", "/?eyzflow_prompt_preview=good-token");
    const { client, browser } = setup({ prompt: undefined }, { permission: "granted" }, { preview: draft });
    await client.start();
    await vi.waitFor(() => expect(hostOf()).not.toBeNull());
    const before = { ...browser.storage.data };
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(hostOf()).toBeNull();
    expect(browser.storage.data).toEqual(before);
  });

  it("gives renderPrompt preview: true, and its answers only close", async () => {
    window.history.replaceState(null, "", "/?eyzflow_prompt_preview=good-token");
    let ctx: PromptRenderContext | null = null;
    const cleanup = vi.fn();
    const { client, browser } = setup(
      {
        prompt: undefined,
        renderPrompt: (c) => {
          ctx = c;
          return cleanup;
        },
      },
      {},
      { preview: web({ style: "block", block: BLOCK }) },
    );
    await client.start();
    await vi.waitFor(() => expect(ctx).not.toBeNull());
    const c = ctx as unknown as PromptRenderContext;
    expect(c.preview).toBe(true);
    c.allow();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(browser.notification.requestPermission).not.toHaveBeenCalled();
  });

  it("does nothing for a wrong token, and does not plan the normal prompt meanwhile", async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/?eyzflow_prompt_preview=bad-token");
    const onError = vi.fn();
    const { client } = setup({ prompt: undefined, onError }, {}, { preview: draft });
    await client.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(hostOf()).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("notification clicks", () => {
  it("calls onOpen with the campaign and link from the service worker", async () => {
    const onOpen = vi.fn();
    const { client, browser } = setup({ onOpen });
    await client.start();
    browser.post({ type: OPEN_MESSAGE, campaignId: "c-1", link: "https://shop.test/title/1", data: { campaign_id: "c-1", link: "https://shop.test/title/1" } });
    browser.post({ type: "something-else" });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith({
      campaignId: "c-1",
      journeyId: null,
      journeyStepId: null,
      link: "https://shop.test/title/1",
      data: { campaign_id: "c-1", link: "https://shop.test/title/1" },
    });
    client.destroy();
    browser.post({ type: OPEN_MESSAGE, campaignId: "c-2", link: null, data: {} });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("gets the click that opened the page (cold start): start() says ready and onOpen runs once", async () => {
    const onOpen = vi.fn();
    const { client, browser } = setup({ onOpen }, { permission: "granted", controlled: true });
    const open = { type: OPEN_MESSAGE, campaignId: "c-9", link: "https://shop.test/t/9", data: { campaign_id: "c-9", link: "https://shop.test/t/9" } };
    browser.worker.pendingOpen = open;
    await client.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(browser.worker.received).toEqual([{ type: "eyzflow-push:ready" }]);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith({ campaignId: "c-9", journeyId: null, journeyStepId: null, link: "https://shop.test/t/9", data: open.data });
    client.destroy();
  });

  it("says ready to the registration's worker when the page has no controller yet", async () => {
    const onOpen = vi.fn();
    const { client, browser } = setup({ onOpen });
    browser.preRegister();
    browser.worker.pendingOpen = { type: OPEN_MESSAGE, campaignId: "c-10", link: null, data: { campaign_id: "c-10", link: "" } };
    await client.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(browser.worker.received).toEqual([{ type: "eyzflow-push:ready" }]);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ campaignId: "c-10" }));
    client.destroy();
  });
});

describe("opens and revenue", () => {
  const opens = (calls: Call[]) => calls.filter((c) => c.url.endsWith("/push-opens"));
  const DAY = 24 * 60 * 60 * 1000;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("reports a campaign open once and gives onOpen the ids", async () => {
    const onOpen = vi.fn();
    const { client, browser, server } = setup({ onOpen });
    await client.start();
    const message = { type: OPEN_MESSAGE, campaignId: "c-1", journeyId: null, journeyStepId: null, link: null, data: { campaign_id: "c-1" } };
    browser.post(message);
    browser.post(message);
    await vi.waitFor(() => expect(opens(server.calls)).toHaveLength(1));
    await settle();
    expect(opens(server.calls)).toHaveLength(1);
    expect(opens(server.calls)[0]).toMatchObject({ method: "POST", body: { campaign_id: "c-1" } });
    expect(opens(server.calls)[0].headers).toMatchObject({ Authorization: "Bearer viewer-token", "x-device-id": "device-1" });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ campaignId: "c-1", journeyId: null, journeyStepId: null }));
  });

  it("reports a journey open with the journey body and gives onOpen journeyId and journeyStepId", async () => {
    const onOpen = vi.fn();
    const { client, browser, server } = setup({ onOpen });
    await client.start();
    browser.post({ type: OPEN_MESSAGE, campaignId: null, journeyId: "j-1", journeyStepId: "s-1", link: "/t/1", data: { journey_id: "j-1", journey_step_id: "s-1", link: "/t/1" } });
    await vi.waitFor(() => expect(opens(server.calls)).toHaveLength(1));
    expect(opens(server.calls)[0].body).toEqual({ journey_id: "j-1", journey_step_id: "s-1" });
    expect(onOpen).toHaveBeenCalledWith({ campaignId: null, journeyId: "j-1", journeyStepId: "s-1", link: "/t/1", data: { journey_id: "j-1", journey_step_id: "s-1", link: "/t/1" } });
  });

  it("reads the journey ids from the data when an older worker leaves them out of the message", async () => {
    const onOpen = vi.fn();
    const { client, browser, server } = setup({ onOpen });
    await client.start();
    browser.post({ type: OPEN_MESSAGE, campaignId: null, link: null, data: { journey_id: "j-2", journey_step_id: "s-2" } });
    await vi.waitFor(() => expect(opens(server.calls)).toHaveLength(1));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ journeyId: "j-2", journeyStepId: "s-2" }));
  });

  it("makes no call when the push carries neither a campaign nor a whole journey step", async () => {
    const onOpen = vi.fn();
    const { client, browser, server } = setup({ onOpen });
    await client.start();
    browser.post({ type: OPEN_MESSAGE, campaignId: null, journeyId: null, journeyStepId: null, link: "/x", data: { link: "/x" } });
    browser.post({ type: OPEN_MESSAGE, campaignId: null, link: null, data: { journey_id: "j-1" } });
    await settle();
    await client.sync();
    await settle();
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(opens(server.calls)).toHaveLength(0);
    expect(browser.storage.data["eyzflow.push.sf-1.opens"]).toBeUndefined();
  });

  it("keeps an open until a viewer signs in, then sends it once", async () => {
    const { client, browser, server, signOut, setToken } = setup();
    signOut();
    await client.start();
    browser.post({ type: OPEN_MESSAGE, campaignId: "c-3", link: null, data: { campaign_id: "c-3" } });
    await settle();
    expect(opens(server.calls)).toHaveLength(0);
    expect(browser.storage.data["eyzflow.push.sf-1.opens"]).toContain("c-3");

    // A sign-in that reloads the page: a new client on the same storage sends it from init.
    browser.advance(DAY - 1000);
    setToken("viewer-token");
    const next = new EYZFlowPushClient(client.options, browser.env);
    await next.start();
    await vi.waitFor(() => expect(opens(server.calls)).toHaveLength(1));
    expect(opens(server.calls)[0].body).toEqual({ campaign_id: "c-3" });
    await next.sync();
    await settle();
    expect(opens(server.calls)).toHaveLength(1);
  });

  it("sends a waiting open on sync() after a sign-in without a page load", async () => {
    const { client, browser, server, signOut, setToken } = setup();
    signOut();
    await client.start();
    browser.post({ type: OPEN_MESSAGE, campaignId: null, link: null, data: { journey_id: "j-4", journey_step_id: "s-4" } });
    await settle();
    setToken("viewer-token");
    await client.sync();
    await vi.waitFor(() => expect(opens(server.calls)).toHaveLength(1));
    expect(opens(server.calls)[0].body).toEqual({ journey_id: "j-4", journey_step_id: "s-4" });
  });

  it("drops an open nobody signed in for within 24 hours", async () => {
    const { client, browser, server, signOut, setToken } = setup();
    signOut();
    await client.start();
    browser.post({ type: OPEN_MESSAGE, campaignId: "c-5", link: null, data: { campaign_id: "c-5" } });
    await settle();
    browser.advance(DAY + 1);
    setToken("viewer-token");
    await client.sync();
    await settle();
    expect(opens(server.calls)).toHaveLength(0);
    expect(browser.storage.data["eyzflow.push.sf-1.opens"]).toBeUndefined();
  });

  it("tries a failed report once more, then drops it, and never throws", async () => {
    const onError = vi.fn();
    const { client, browser, server } = setup({ onError }, {}, { status: (call) => (call.url.endsWith("/push-opens") ? json(503, { message: "Busy" }) : null) });
    await client.start();
    browser.post({ type: OPEN_MESSAGE, campaignId: "c-6", link: null, data: { campaign_id: "c-6" } });
    await vi.waitFor(() => expect(opens(server.calls)).toHaveLength(1));
    await client.sync();
    await vi.waitFor(() => expect(opens(server.calls)).toHaveLength(2));
    await client.sync();
    await settle();
    expect(opens(server.calls)).toHaveLength(2);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ status: 503 }));
    expect(browser.storage.data["eyzflow.push.sf-1.opens"]).toBeUndefined();
  });

  it("retries by itself once after a while", async () => {
    vi.useFakeTimers();
    let fail = true;
    const { client, browser, server } = setup({}, {}, { status: (call) => (call.url.endsWith("/push-opens") && fail ? json(500, {}) : null) });
    await client.start();
    browser.post({ type: OPEN_MESSAGE, campaignId: "c-8", link: null, data: { campaign_id: "c-8" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(opens(server.calls)).toHaveLength(1);
    fail = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(opens(server.calls)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(opens(server.calls)).toHaveLength(2);
    client.destroy();
  });

  it("drops an open the backend refuses as wrong without a second try", async () => {
    const { client, browser, server } = setup({ onError: () => undefined }, {}, { status: (call) => (call.url.endsWith("/push-opens") ? json(400, { code: "push_ref_required" }) : null) });
    await client.start();
    browser.post({ type: OPEN_MESSAGE, campaignId: "c-7", link: null, data: { campaign_id: "c-7" } });
    await vi.waitFor(() => expect(opens(server.calls)).toHaveLength(1));
    await client.sync();
    await settle();
    expect(opens(server.calls)).toHaveLength(1);
  });

  it("reports when an onOpen handler throws, and the open still goes out", async () => {
    const { client, browser, server } = setup({ onOpen: () => { throw new Error("app bug"); }, onError: () => undefined });
    await client.start();
    browser.post({ type: OPEN_MESSAGE, campaignId: "c-9", link: null, data: { campaign_id: "c-9" } });
    await vi.waitFor(() => expect(opens(server.calls)).toHaveLength(1));
  });

  it("reads the ids the worker put in the address, reports once and cleans the address bar", async () => {
    window.history.replaceState({ page: 1 }, "", "/t/1?ref=mail&eyz_push_journey=j-7&eyz_push_step=s-7#play");
    const { client, browser, server } = setup({}, { permission: "granted", controlled: true });
    // The worker also hands the same click over: still one report.
    browser.worker.pendingOpen = { type: OPEN_MESSAGE, campaignId: null, journeyId: "j-7", journeyStepId: "s-7", link: "/t/1", data: { journey_id: "j-7", journey_step_id: "s-7" } };
    await client.start();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/t/1?ref=mail#play");
    expect(window.history.state).toEqual({ page: 1 });
    await vi.waitFor(() => expect(opens(server.calls)).toHaveLength(1));
    await settle();
    expect(opens(server.calls)).toHaveLength(1);
    expect(opens(server.calls)[0].body).toEqual({ journey_id: "j-7", journey_step_id: "s-7" });
    client.destroy();
  });

  it("cleans the address while signed out and sends the open after sign-in", async () => {
    window.history.replaceState(null, "", "/?eyz_push_campaign=c-10");
    const { client, server, signOut, setToken } = setup();
    signOut();
    await client.start();
    expect(window.location.search).toBe("");
    await settle();
    expect(opens(server.calls)).toHaveLength(0);
    setToken("viewer-token");
    await client.sync();
    await vi.waitFor(() => expect(opens(server.calls)).toHaveLength(1));
    expect(opens(server.calls)[0].body).toEqual({ campaign_id: "c-10" });
  });
});

describe("open query parameters", () => {
  it("round-trip through the address and leave the rest of it alone", () => {
    const campaign = withOpenParams("https://shop.test/t/1?x=1#h", { campaign_id: "c-1" });
    expect(campaign).toBe("https://shop.test/t/1?x=1&eyz_push_campaign=c-1#h");
    expect(readOpenParams(campaign)).toEqual({ ref: { campaign_id: "c-1" }, found: true, url: "https://shop.test/t/1?x=1#h" });
    const journey = withOpenParams("https://shop.test/", { journey_id: "j 1", journey_step_id: "s&1" });
    expect(readOpenParams(journey)).toEqual({ ref: { journey_id: "j 1", journey_step_id: "s&1" }, found: true, url: "https://shop.test/" });
    expect(readOpenParams("https://shop.test/a?b=1")).toEqual({ ref: null, found: false, url: "https://shop.test/a?b=1" });
    expect(readOpenParams("https://shop.test/a?eyz_push_journey=j")).toEqual({ ref: null, found: true, url: "https://shop.test/a" });
  });

  it("pushRefFrom needs a campaign or a journey with its step", () => {
    expect(pushRefFrom({ campaign_id: "c" })).toEqual({ campaign_id: "c" });
    expect(pushRefFrom({ journey_id: "j", journey_step_id: "s" })).toEqual({ journey_id: "j", journey_step_id: "s" });
    expect(pushRefFrom({ journey_id: "j" })).toBeNull();
    expect(pushRefFrom({ campaign_id: "  " })).toBeNull();
    expect(pushRefFrom(null)).toBeNull();
  });
});

describe("EYZFlowPush", () => {
  it("needs init first and checks its options", async () => {
    const push = createEYZFlowPush(fakeBrowser().env);
    await expect(push.getState()).rejects.toMatchObject({ code: "not_initialized" });
    await expect(push.init({} as EYZFlowPushOptions)).rejects.toMatchObject({ code: "not_initialized" });
    expect(push.version).toBe("0.3.1");
  });

  it("works end to end through the singleton API", async () => {
    const browser = fakeBrowser();
    const server = backend();
    browser.env.fetch = server.fetch;
    const push = createEYZFlowPush(browser.env);
    const initial = await push.init({ storefrontId: "sf-1", accessToken: () => "viewer-token", prompt: false });
    expect(initial).toMatchObject({ supported: true, permission: "default", subscribed: false, registered: false });
    await push.enable({ marketingOptIn: false });
    await expect(push.getState()).resolves.toMatchObject({ subscribed: true, registered: true, marketingOptIn: false });
    await push.setConsent(true);
    await expect(push.disable()).resolves.toMatchObject({ subscribed: false, registered: false });
    expect(push.isSupported().supported).toBe(true);
  });
});
