// eyzflow-push-sw.js: EYZFlow storefront push in the site's service worker. Serve it from the site's own origin
// (best at the root), or load it into an existing worker with importScripts("/eyzflow-push-sw.js").
import { isReadyMessage } from "../messages";
import {
  handleNotificationClick,
  handlePush,
  handleReady,
  handleSubscriptionChange,
  pendingOpenStore,
  readSettings,
  type CacheStorageLike,
  type WorkerClient,
  type WorkerScope,
  type WorkerSettings,
} from "./handlers";

declare const self: ServiceWorkerGlobalScope & { EYZFlowPushSW?: WorkerSettings; __eyzflowPushInstalled?: boolean };

if (!self.__eyzflowPushInstalled) {
  self.__eyzflowPushInstalled = true;
  const scope: WorkerScope = {
    registration: self.registration as unknown as WorkerScope["registration"],
    clients: self.clients as unknown as WorkerScope["clients"],
    pending: pendingOpenStore(self.registration.scope, typeof caches !== "undefined" ? (caches as unknown as CacheStorageLike) : null),
  };
  const settings = () => readSettings(self, self.location.href);

  self.addEventListener("push", (event) => {
    void handlePush(event, scope, settings());
  });
  self.addEventListener("notificationclick", (event) => {
    void handleNotificationClick(event, scope, settings());
  });
  // Only answers the library's own "ready"; other messages are left to the host worker.
  self.addEventListener("message", (event) => {
    if (!isReadyMessage(event.data)) return;
    event.waitUntil(handleReady(event.source as unknown as WorkerClient | null, scope));
  });
  // Served as the site's worker by itself (not imported into another): take over at once, so the page can subscribe
  // right after the first visit. An imported copy leaves the host worker's own lifecycle alone.
  if (/\/eyzflow-push-sw\.js$/.test(self.location.pathname)) {
    self.addEventListener("install", () => {
      void self.skipWaiting();
    });
    self.addEventListener("activate", (event) => {
      event.waitUntil(self.clients.claim());
    });
  }
  self.addEventListener("pushsubscriptionchange", (event) => {
    void handleSubscriptionChange(event as ExtendableEvent, scope);
  });
}
