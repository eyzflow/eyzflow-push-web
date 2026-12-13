// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";

// Loads the built eyzflow-push-sw.js into a stand-in for a service worker and fires its events.
const file = resolve(process.cwd(), "dist/eyzflow-push-sw.js");

type Listener = (event: unknown) => void;

function load(path: string) {
  const listeners: Record<string, Listener[]> = {};
  const showNotification = vi.fn(async () => undefined);
  const openWindow = vi.fn(async () => null);
  const page = { url: "https://shop.test/", postMessage: vi.fn(), focus: vi.fn(async () => undefined) };
  const self: Record<string, unknown> = {
    location: new URL(`https://shop.test${path}`),
    registration: { scope: "https://shop.test/", showNotification },
    clients: { matchAll: vi.fn(async () => [page]), openWindow, claim: vi.fn(async () => undefined) },
    skipWaiting: vi.fn(async () => undefined),
    addEventListener: (type: string, fn: Listener) => {
      (listeners[type] ??= []).push(fn);
    },
  };
  self.self = self;
  const code = readFileSync(file, "utf8");
  runInNewContext(code, { self, URL, console });
  runInNewContext(code, { self, URL, console });
  return { listeners, showNotification, openWindow, page, self };
}

describe("built service worker", () => {
  beforeAll(() => {
    execFileSync(process.execPath, ["scripts/build.mjs"], { stdio: "ignore" });
  });

  it("registers its handlers once, even when imported twice", () => {
    const { listeners } = load("/eyzflow-push-sw.js");
    expect(listeners.push).toHaveLength(1);
    expect(listeners.notificationclick).toHaveLength(1);
    expect(listeners.pushsubscriptionchange).toHaveLength(1);
    expect(listeners.message).toHaveLength(1);
    expect(listeners.install).toHaveLength(1);
  });

  it("leaves the host worker's lifecycle alone when imported into another worker", () => {
    const { listeners } = load("/sw.js");
    expect(listeners.install).toBeUndefined();
    expect(listeners.activate).toBeUndefined();
    expect(listeners.push).toHaveLength(1);
  });

  it("shows a push and handles its click", async () => {
    const { listeners, showNotification, openWindow, page } = load("/eyzflow-push-sw.js?icon=/i.png");
    const waits: Promise<unknown>[] = [];
    const waitUntil = (p: Promise<unknown>) => waits.push(p);
    const body = JSON.stringify({ title: "Hi", body: "There", image: null, data: { campaign_id: "c", link: "https://shop.test/t" } });
    listeners.push[0]({ waitUntil, data: { json: () => JSON.parse(body), text: () => body } });
    await Promise.all(waits);
    expect(showNotification).toHaveBeenCalledWith("Hi", expect.objectContaining({ body: "There", icon: "/i.png", data: { campaign_id: "c", link: "https://shop.test/t" } }));
    listeners.notificationclick[0]({ waitUntil, notification: { data: { campaign_id: "c", link: "https://shop.test/t" }, close: () => undefined } });
    await Promise.all(waits);
    expect(openWindow).toHaveBeenCalledWith("https://shop.test/t?eyz_push_campaign=c");
    expect(page.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "eyzflow-push:open", campaignId: "c" }));
  });

  it("hands a click to the page it opened once that page says it is ready", async () => {
    const { listeners, openWindow, page } = load("/eyzflow-push-sw.js");
    const opened = { url: "https://shop.test/t/5", postMessage: vi.fn() };
    openWindow.mockImplementation(async () => opened as never);
    const waits: Promise<unknown>[] = [];
    const waitUntil = (p: Promise<unknown>) => waits.push(p);
    listeners.notificationclick[0]({ waitUntil, notification: { data: { campaign_id: "c-5", link: "/t/5" }, close: () => undefined } });
    await Promise.all(waits);
    expect(openWindow).toHaveBeenCalledWith("https://shop.test/t/5?eyz_push_campaign=c-5");
    expect(page.postMessage).not.toHaveBeenCalled();

    listeners.message[0]({ waitUntil, data: { type: "someone-else" }, source: opened });
    listeners.message[0]({ waitUntil, data: { type: "eyzflow-push:ready" }, source: opened });
    listeners.message[0]({ waitUntil, data: { type: "eyzflow-push:ready" }, source: opened });
    await Promise.all(waits);
    expect(opened.postMessage).toHaveBeenCalledTimes(1);
    expect(opened.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "eyzflow-push:open", campaignId: "c-5", link: "/t/5" }));
  });
});
