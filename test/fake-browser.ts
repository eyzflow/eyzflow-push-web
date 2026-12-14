import { vi } from "vitest";
import type { PushEnv } from "../src/client";
import { base64UrlToUint8Array } from "../src/base64url";
import { memoryStore } from "./helpers";

let counter = 0;

export class FakeSubscription {
  readonly endpoint: string;
  readonly options: { applicationServerKey: ArrayBuffer | null };
  unsubscribed = false;

  constructor(
    private readonly manager: FakePushManager,
    key: string | null,
    endpoint?: string,
  ) {
    counter += 1;
    this.endpoint = endpoint ?? `https://fcm.googleapis.com/fcm/send/endpoint-${counter}`;
    this.options = { applicationServerKey: key ? base64UrlToUint8Array(key).buffer : null };
  }

  toJSON() {
    return { endpoint: this.endpoint, expirationTime: null, keys: { p256dh: `p256dh-${this.endpoint}`, auth: "auth-secret" } };
  }

  unsubscribe = vi.fn(async () => {
    this.unsubscribed = true;
    if (this.manager.current === this) this.manager.current = null;
    return true;
  });
}

export class FakePushManager {
  current: FakeSubscription | null = null;
  subscribe = vi.fn(async (options: { applicationServerKey: Uint8Array }) => {
    let raw = "";
    for (const b of options.applicationServerKey) raw += String.fromCharCode(b);
    const key = btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    this.current = new FakeSubscription(this, key);
    return this.current;
  });
  getSubscription = vi.fn(async () => this.current);
}

export function fakeBrowser(options: { permission?: NotificationPermission; answer?: NotificationPermission; controlled?: boolean } = {}) {
  const pushManager = new FakePushManager();
  const listeners = new Set<(event: MessageEvent) => void>();
  const post = (data: unknown) => {
    for (const fn of listeners) fn(new MessageEvent("message", { data }));
  };
  /** What the page posted to the worker. `pendingOpen` is what the worker answers "ready" with, once. */
  const worker = {
    received: [] as unknown[],
    pendingOpen: null as unknown,
    postMessage: vi.fn((message: unknown) => {
      worker.received.push(message);
      if ((message as { type?: string })?.type === "eyzflow-push:ready" && worker.pendingOpen) {
        const reply = worker.pendingOpen;
        worker.pendingOpen = null;
        queueMicrotask(() => post(reply));
      }
    }),
  };
  const registration = { active: worker, installing: null, waiting: null, pushManager, scope: "https://shop.test/" };
  let registered = false;
  const serviceWorker = {
    controller: (options.controlled ? worker : null) as typeof worker | null,
    register: vi.fn(async () => {
      registered = true;
      return registration;
    }),
    getRegistration: vi.fn(async () => (registered ? registration : undefined)),
    addEventListener: vi.fn((type: string, fn: (event: MessageEvent) => void) => {
      if (type === "message") listeners.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: (event: MessageEvent) => void) => {
      if (type === "message") listeners.delete(fn);
    }),
    startMessages: vi.fn(),
  };
  const notification = {
    permission: options.permission ?? ("default" as NotificationPermission),
    requestPermission: vi.fn(async () => {
      notification.permission = options.answer ?? "granted";
      return notification.permission;
    }),
  };
  /** The Permissions API's status for "notifications": `change` fires when the viewer changes it in site settings. */
  const permissionStatus = new EventTarget() as EventTarget & { state: PermissionState };
  Object.defineProperty(permissionStatus, "state", { get: () => (notification.permission === "default" ? "prompt" : notification.permission) });
  const permissions = { query: vi.fn(async () => permissionStatus) };
  const storage = memoryStore({ "eyzflow.deviceId": "device-1" });
  let now = Date.UTC(2026, 0, 1);
  const env: PushEnv = {
    window,
    navigator: { serviceWorker, permissions } as unknown as Navigator,
    Notification: notification,
    storage,
    now: () => now,
    support: { supported: true, reason: null, ios: false },
  };
  return {
    env,
    pushManager,
    registration,
    serviceWorker,
    notification,
    storage,
    advance: (ms: number) => {
      now += ms;
    },
    worker,
    post,
    permissions,
    /** The viewer changes the permission in the browser's site settings. */
    setPermissionByHand: (value: NotificationPermission) => {
      notification.permission = value;
      permissionStatus.dispatchEvent(new Event("change"));
    },
    preRegister: () => {
      registered = true;
    },
  };
}
