import { describe, expect, it, vi } from "vitest";
import {
  PENDING_OPEN_TTL_MS,
  handleNotificationClick,
  handlePush,
  handleReady,
  handleSubscriptionChange,
  parsePushPayload,
  pendingOpenStore,
  readSettings,
  targetUrl,
  type CacheStorageLike,
  type WorkerClient,
  type WorkerScope,
} from "../src/sw/handlers";
import { OPEN_MESSAGE, SUBSCRIPTION_CHANGE_MESSAGE } from "../src/messages";

const SCOPE = "https://shop.test/";

function client(url: string): WorkerClient & { postMessage: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn> } {
  const c = { url, postMessage: vi.fn(), focus: vi.fn(async () => c) };
  return c;
}

function worker(windows: WorkerClient[] = [], options: { pending?: boolean; caches?: CacheStorageLike } = {}) {
  const showNotification = vi.fn<WorkerScope["registration"]["showNotification"]>(async () => undefined);
  const opened: ReturnType<typeof client>[] = [];
  const openWindow = vi.fn<WorkerScope["clients"]["openWindow"]>(async (url: string) => {
    const c = client(url);
    opened.push(c);
    return c;
  });
  const matchAll = vi.fn(async () => windows);
  let now = Date.UTC(2026, 0, 1);
  const scope: WorkerScope = {
    registration: { scope: SCOPE, showNotification },
    clients: { matchAll, openWindow },
    pending: options.pending ? pendingOpenStore(SCOPE, options.caches) : undefined,
    now: () => now,
  };
  return {
    scope,
    showNotification,
    openWindow,
    matchAll,
    opened,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

/** A Cache API stand-in that outlives the store, like the browser's cache outlives a stopped worker. */
function fakeCaches(): CacheStorageLike & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    open: async () => ({
      put: async (request: string, response: Response) => {
        entries.set(request, await response.text());
      },
      match: async (request: string) => (entries.has(request) ? new Response(entries.get(request)) : undefined),
      delete: async (request: string) => entries.delete(request),
    }),
  };
}

function pushEvent(payload: unknown) {
  const waitUntil = vi.fn();
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  return {
    waitUntil,
    data:
      payload === null
        ? null
        : {
            text: () => text,
            json: () => JSON.parse(text),
          },
  };
}

function clickEvent(data: unknown) {
  return { waitUntil: vi.fn(), notification: { data, close: vi.fn() } };
}

describe("push", () => {
  it("shows the backend's payload with image and data", async () => {
    const { scope, showNotification } = worker();
    const event = pushEvent({ title: "New in December", body: "Five films.", image: "https://cdn.test/a.jpg", data: { campaign_id: "c-1", link: "https://shop.test/t/1" } });
    await handlePush(event, scope, { icon: "/icon.png", badge: "/badge.png" });
    expect(event.waitUntil).toHaveBeenCalledTimes(1);
    expect(showNotification).toHaveBeenCalledWith("New in December", {
      body: "Five films.",
      image: "https://cdn.test/a.jpg",
      icon: "/icon.png",
      badge: "/badge.png",
      tag: "eyzflow-c-1",
      data: { campaign_id: "c-1", link: "https://shop.test/t/1" },
    });
  });

  it("leaves the image out when it is null", async () => {
    const { scope, showNotification } = worker();
    await handlePush(pushEvent({ title: "T", body: "B", image: null, data: { campaign_id: "c", link: "" } }), scope);
    const options = showNotification.mock.calls[0][1] as Record<string, unknown>;
    expect("image" in options).toBe(false);
    expect("icon" in options).toBe(false);
  });

  it("still shows something for an empty or plain-text push", async () => {
    const { scope, showNotification } = worker();
    await handlePush(pushEvent(null), scope);
    await handlePush(pushEvent("hello"), scope, { defaultTitle: "Shop" });
    expect(showNotification.mock.calls[0][0]).toBe("shop.test");
    expect(showNotification.mock.calls[1]).toEqual(["Shop", { body: "hello", data: {} }]);
  });

  it("parsePushPayload keeps the data as it came", () => {
    expect(parsePushPayload(pushEvent({ title: "T", body: "B", data: { campaign_id: "x", link: "y", extra: "z" } }).data, {}, SCOPE)).toEqual({
      title: "T",
      body: "B",
      image: null,
      data: { campaign_id: "x", link: "y", extra: "z" },
    });
  });
});

describe("notificationclick", () => {
  it("focuses the tab already showing the link and tells the site's pages", async () => {
    const showing = client("https://shop.test/t/1");
    const other = client("https://shop.test/");
    const foreign = client("https://elsewhere.test/");
    const { scope, openWindow } = worker([other, showing, foreign]);
    const event = clickEvent({ campaign_id: "c-1", link: "https://shop.test/t/1" });
    await handleNotificationClick(event, scope);
    expect(event.notification.close).toHaveBeenCalled();
    expect(event.waitUntil).toHaveBeenCalledTimes(1);
    expect(showing.focus).toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
    const message = {
      type: OPEN_MESSAGE,
      campaignId: "c-1",
      journeyId: null,
      journeyStepId: null,
      link: "https://shop.test/t/1",
      data: { campaign_id: "c-1", link: "https://shop.test/t/1" },
    };
    expect(showing.postMessage).toHaveBeenCalledWith(message);
    expect(other.postMessage).toHaveBeenCalledWith(message);
    expect(foreign.postMessage).not.toHaveBeenCalled();
  });

  it("opens the link when no tab shows it", async () => {
    const open = client("https://shop.test/");
    const { scope, openWindow } = worker([open]);
    await handleNotificationClick(clickEvent({ campaign_id: "c-2", link: "https://shop.test/t/2" }), scope);
    expect(openWindow).toHaveBeenCalledWith("https://shop.test/t/2?eyz_push_campaign=c-2");
    expect(open.postMessage).toHaveBeenCalledWith(expect.objectContaining({ campaignId: "c-2" }));
  });

  it("opens the site for an empty link or an app link", async () => {
    const { scope, openWindow } = worker();
    await handleNotificationClick(clickEvent({ campaign_id: "c", link: "" }), scope);
    await handleNotificationClick(clickEvent({ campaign_id: "c", link: "myapp://title/1" }), scope);
    await handleNotificationClick(clickEvent(null), scope);
    expect(openWindow.mock.calls.map((c) => c[0])).toEqual([`${SCOPE}?eyz_push_campaign=c`, `${SCOPE}?eyz_push_campaign=c`, SCOPE]);
  });

  it("with openLinks false only brings the site forward", async () => {
    const page = client("https://shop.test/account");
    const { scope, openWindow } = worker([page]);
    await handleNotificationClick(clickEvent({ campaign_id: "c", link: "https://shop.test/t/9" }), scope, { openLinks: false });
    expect(openWindow).not.toHaveBeenCalled();
    expect(page.focus).toHaveBeenCalled();
    expect(page.postMessage).toHaveBeenCalledWith(expect.objectContaining({ link: "https://shop.test/t/9" }));
  });

  it("adds the journey ids to the page it opens, keeping the link's own query and hash", async () => {
    const { scope, openWindow, opened } = worker([], { pending: true });
    const data = { journey_id: "j-1", journey_step_id: "s-2", link: "/t/3?ref=mail#play" };
    await handleNotificationClick(clickEvent(data), scope);
    expect(openWindow).toHaveBeenCalledWith("https://shop.test/t/3?ref=mail&eyz_push_journey=j-1&eyz_push_step=s-2#play");
    await handleReady(opened[0], scope);
    expect(opened[0].postMessage).toHaveBeenCalledWith({
      type: OPEN_MESSAGE,
      campaignId: null,
      journeyId: "j-1",
      journeyStepId: "s-2",
      link: "/t/3?ref=mail#play",
      data,
    });
  });

  it("still finds the tab showing the link, which has no ids in its address", async () => {
    const showing = client("https://shop.test/t/4?ref=mail");
    const { scope, openWindow } = worker([showing]);
    await handleNotificationClick(clickEvent({ journey_id: "j-1", journey_step_id: "s-1", link: "https://shop.test/t/4?ref=mail" }), scope);
    expect(openWindow).not.toHaveBeenCalled();
    expect(showing.focus).toHaveBeenCalled();
    expect(showing.postMessage).toHaveBeenCalledWith(expect.objectContaining({ journeyId: "j-1", journeyStepId: "s-1" }));
  });

  it("gives another site no ids, and adds none without a campaign or a whole journey step", async () => {
    const { scope, openWindow } = worker();
    await handleNotificationClick(clickEvent({ campaign_id: "c-1", link: "https://other.test/a?x=1" }), scope);
    await handleNotificationClick(clickEvent({ journey_id: "j-1", link: "https://shop.test/t/1" }), scope);
    await handleNotificationClick(clickEvent({ link: "https://shop.test/t/2" }), scope);
    expect(openWindow.mock.calls.map((c) => c[0])).toEqual(["https://other.test/a?x=1", "https://shop.test/t/1", "https://shop.test/t/2"]);
  });

  it("tags a journey push by journey and step", async () => {
    const { scope, showNotification } = worker();
    await handlePush(pushEvent({ title: "T", body: "B", data: { journey_id: "j-1", journey_step_id: "s-1" } }), scope);
    expect(showNotification.mock.calls[0][1]).toMatchObject({ tag: "eyzflow-j-1-s-1" });
  });

  it("targetUrl resolves relative links against the site", () => {
    expect(targetUrl("/t/1?x=1", SCOPE)).toBe("https://shop.test/t/1?x=1");
    expect(targetUrl("https://other.test/a", SCOPE)).toBe("https://other.test/a");
    expect(targetUrl("javascript:alert(1)", SCOPE)).toBe(SCOPE);
    expect(targetUrl(null, SCOPE)).toBe(SCOPE);
  });
});

describe("a click that opens a new window", () => {
  const data = { campaign_id: "c-7", link: "https://shop.test/t/7" };
  const message = { type: OPEN_MESSAGE, campaignId: "c-7", journeyId: null, journeyStepId: null, link: "https://shop.test/t/7", data };

  it("keeps the click for the opened page and hands it over once when that page is ready", async () => {
    const other = client("https://shop.test/account");
    const { scope, openWindow, opened } = worker([other], { pending: true });
    await handleNotificationClick(clickEvent(data), scope);
    expect(openWindow).toHaveBeenCalledWith("https://shop.test/t/7?eyz_push_campaign=c-7");
    // Only the new page counts the click.
    expect(other.postMessage).not.toHaveBeenCalled();
    await handleReady(opened[0], scope);
    await handleReady(opened[0], scope);
    expect(opened[0].postMessage).toHaveBeenCalledTimes(1);
    expect(opened[0].postMessage).toHaveBeenCalledWith(message);
  });

  it("reaches the page when no tab of the site was open (cold start)", async () => {
    const { scope, opened } = worker([], { pending: true });
    await handleNotificationClick(clickEvent(data), scope);
    await handleReady(opened[0], scope);
    expect(opened[0].postMessage).toHaveBeenCalledWith(message);
  });

  it("survives the worker being stopped between the click and the page", async () => {
    const caches = fakeCaches();
    const first = worker([], { pending: true, caches });
    await handleNotificationClick(clickEvent(data), first.scope);
    expect(caches.entries.size).toBe(1);
    // A new worker instance: memory is gone, the cache is not.
    const second = worker([], { pending: true, caches });
    const page = client("https://shop.test/t/7");
    await handleReady(page, second.scope);
    expect(page.postMessage).toHaveBeenCalledWith(message);
    expect(caches.entries.size).toBe(0);
  });

  it("drops a click older than the time limit", async () => {
    const { scope, opened, advance } = worker([], { pending: true });
    await handleNotificationClick(clickEvent(data), scope);
    advance(PENDING_OPEN_TTL_MS + 1);
    await handleReady(opened[0], scope);
    expect(opened[0].postMessage).not.toHaveBeenCalled();
    advance(-PENDING_OPEN_TTL_MS - 1);
    await handleReady(opened[0], scope);
    expect(opened[0].postMessage).not.toHaveBeenCalled();
  });

  it("does not keep a click whose link leaves the site, and tells open pages instead", async () => {
    const page = client("https://shop.test/");
    const { scope, opened } = worker([page], { pending: true });
    await handleNotificationClick(clickEvent({ campaign_id: "c-8", link: "https://other.test/x" }), scope);
    expect(page.postMessage).toHaveBeenCalledWith(expect.objectContaining({ campaignId: "c-8" }));
    await handleReady(page, scope);
    expect(page.postMessage).toHaveBeenCalledTimes(1);
    expect(opened).toHaveLength(1);
  });

  it("tells the open pages when the window could not be opened", async () => {
    const page = client("https://shop.test/");
    const { scope, openWindow } = worker([page], { pending: true });
    openWindow.mockImplementationOnce(async () => null);
    await handleNotificationClick(clickEvent(data), scope);
    expect(page.postMessage).toHaveBeenCalledWith(message);
    await handleReady(page, scope);
    expect(page.postMessage).toHaveBeenCalledTimes(1);
  });

  it("ignores ready from another site", async () => {
    const { scope } = worker([], { pending: true });
    await handleNotificationClick(clickEvent(data), scope);
    const foreign = client("https://elsewhere.test/");
    await handleReady(foreign, scope);
    expect(foreign.postMessage).not.toHaveBeenCalled();
  });
});

describe("pushsubscriptionchange and settings", () => {
  it("tells the site's pages to register again", async () => {
    const page = client("https://shop.test/");
    const { scope } = worker([page]);
    const event = { waitUntil: vi.fn() };
    await handleSubscriptionChange(event, scope);
    expect(event.waitUntil).toHaveBeenCalled();
    expect(page.postMessage).toHaveBeenCalledWith({ type: SUBSCRIPTION_CHANGE_MESSAGE });
  });

  it("reads settings from the global and the worker URL", () => {
    expect(readSettings({}, "https://shop.test/eyzflow-push-sw.js?icon=%2Fi.png&badge=%2Fb.png&title=Shop&openLinks=0")).toEqual({
      icon: "/i.png",
      badge: "/b.png",
      defaultTitle: "Shop",
      openLinks: false,
    });
    expect(readSettings({ EYZFlowPushSW: { icon: "/own.png" } }, "https://shop.test/sw.js?icon=/q.png").icon).toBe("/own.png");
  });
});
