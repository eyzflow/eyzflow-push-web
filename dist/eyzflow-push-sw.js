/*! @eyzflow/push-web 0.2.0 | MIT License | Copyright (c) 2026 EYZ Media */
"use strict";
(() => {
  // src/messages.ts
  var OPEN_MESSAGE = "eyzflow-push:open";
  var SUBSCRIPTION_CHANGE_MESSAGE = "eyzflow-push:subscription-change";
  var READY_MESSAGE = "eyzflow-push:ready";
  function isReadyMessage(value) {
    return typeof value === "object" && value !== null && value.type === READY_MESSAGE;
  }
  var OPEN_QUERY_PARAMS = {
    campaign: "eyz_push_campaign",
    journey: "eyz_push_journey",
    step: "eyz_push_step"
  };
  function idOf(value) {
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }
  function pushRefFrom(data) {
    if (!data || typeof data !== "object") return null;
    const campaign = idOf(data.campaign_id);
    if (campaign) return { campaign_id: campaign };
    const journey = idOf(data.journey_id);
    const step = idOf(data.journey_step_id);
    return journey && step ? { journey_id: journey, journey_step_id: step } : null;
  }
  function withOpenParams(url, ref) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return url;
    }
    const params = parsed.searchParams;
    params.delete(OPEN_QUERY_PARAMS.campaign);
    params.delete(OPEN_QUERY_PARAMS.journey);
    params.delete(OPEN_QUERY_PARAMS.step);
    if ("campaign_id" in ref) params.set(OPEN_QUERY_PARAMS.campaign, ref.campaign_id);
    else {
      params.set(OPEN_QUERY_PARAMS.journey, ref.journey_id);
      params.set(OPEN_QUERY_PARAMS.step, ref.journey_step_id);
    }
    return parsed.href;
  }

  // src/sw/handlers.ts
  var PENDING_OPEN_TTL_MS = 2 * 60 * 1e3;
  var PENDING_CACHE = "eyzflow-push";
  function pendingOpenStore(scopeUrl, caches2) {
    let memory = null;
    let queue = Promise.resolve();
    const key = new URL("__eyzflow-push/pending-open", scopeUrl).href;
    const cache = () => caches2 ? caches2.open(PENDING_CACHE).catch(() => null) : Promise.resolve(null);
    const serial = (run) => {
      const next = queue.then(run, run);
      queue = next.catch(() => void 0);
      return next;
    };
    return {
      put: (value) => serial(async () => {
        memory = value;
        const store = await cache();
        await store?.put(key, new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } })).catch(() => void 0);
      }),
      take: () => serial(async () => {
        let value = memory;
        memory = null;
        const store = await cache();
        if (!value && store) {
          const stored = await store.match(key).catch(() => void 0);
          value = stored ? await stored.json().catch(() => null) : null;
        }
        await store?.delete(key).catch(() => false);
        return value;
      }),
      clear: () => serial(async () => {
        memory = null;
        const store = await cache();
        await store?.delete(key).catch(() => false);
      })
    };
  }
  function str(value) {
    return typeof value === "string" && value.trim() ? value : null;
  }
  function parsePushPayload(data, settings, scope) {
    let raw = {};
    if (data) {
      try {
        const parsed = data.json();
        if (parsed && typeof parsed === "object") raw = parsed;
      } catch {
        try {
          raw = { body: data.text() };
        } catch {
          raw = {};
        }
      }
    }
    const fallbackTitle = settings.defaultTitle ?? hostOf(scope);
    const rawData = raw.data && typeof raw.data === "object" ? raw.data : {};
    return {
      title: str(raw.title) ?? fallbackTitle,
      body: typeof raw.body === "string" ? raw.body : "",
      image: str(raw.image),
      data: { ...rawData }
    };
  }
  function hostOf(url) {
    try {
      return new URL(url).host;
    } catch {
      return "";
    }
  }
  function handlePush(event, scope, settings = {}) {
    const payload = parsePushPayload(event.data, settings, scope.registration.scope);
    const options = { body: payload.body, data: payload.data };
    if (payload.image) options.image = payload.image;
    if (settings.icon) options.icon = settings.icon;
    if (settings.badge) options.badge = settings.badge;
    const ref = pushRefFrom(payload.data);
    if (ref) options.tag = "campaign_id" in ref ? `eyzflow-${ref.campaign_id}` : `eyzflow-${ref.journey_id}-${ref.journey_step_id}`;
    const shown = scope.registration.showNotification(payload.title, options);
    event.waitUntil(shown);
    return shown;
  }
  function targetUrl(link, scope) {
    if (link) {
      try {
        const url = new URL(link, scope);
        if (url.protocol === "https:" || url.protocol === "http:") return url.href;
      } catch {
      }
    }
    return scope;
  }
  function sameUrl(a, b) {
    try {
      const x = new URL(a);
      const y = new URL(b);
      return x.origin === y.origin && x.pathname === y.pathname && x.search === y.search;
    } catch {
      return a === b;
    }
  }
  function sameOrigin(a, b) {
    try {
      return new URL(a).origin === new URL(b).origin;
    } catch {
      return false;
    }
  }
  function handleNotificationClick(event, scope, settings = {}) {
    event.notification.close();
    const data = event.notification.data && typeof event.notification.data === "object" ? event.notification.data : {};
    const link = str(data.link);
    const ref = pushRefFrom(data);
    const message = {
      type: OPEN_MESSAGE,
      campaignId: ref && "campaign_id" in ref ? ref.campaign_id : null,
      journeyId: ref && "journey_id" in ref ? ref.journey_id : null,
      journeyStepId: ref && "journey_step_id" in ref ? ref.journey_step_id : null,
      link,
      data
    };
    const root = scope.registration.scope;
    const target = settings.openLinks === false ? root : targetUrl(link, root);
    const opens = ref && sameOrigin(target, root) ? withOpenParams(target, ref) : target;
    const now = scope.now ?? Date.now;
    const done = (async () => {
      const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
      const site = windows.filter((client) => sameOrigin(client.url, root));
      const showing = windows.find((client) => sameUrl(client.url, target));
      let handedToNewPage = false;
      if (showing?.focus) {
        await showing.focus().catch(() => void 0);
      } else if (settings.openLinks === false && site[0]?.focus) {
        await site[0].focus().catch(() => void 0);
      } else {
        const waits = !!scope.pending && sameOrigin(target, root);
        if (waits) await scope.pending?.put({ message, target: opens, at: now() }).catch(() => void 0);
        const opened = await scope.clients.openWindow(opens).catch(() => null);
        if (waits && opened) handedToNewPage = true;
        else if (waits) await scope.pending?.clear().catch(() => void 0);
      }
      if (handedToNewPage) return;
      for (const client of site) {
        try {
          client.postMessage(message);
        } catch {
        }
      }
    })();
    event.waitUntil(done);
    return done;
  }
  async function handleReady(source, scope) {
    if (!source || !scope.pending || !sameOrigin(source.url, scope.registration.scope)) return;
    const pending = await scope.pending.take();
    if (!pending) return;
    const now = (scope.now ?? Date.now)();
    if (now - pending.at > PENDING_OPEN_TTL_MS || now < pending.at) return;
    try {
      source.postMessage(pending.message);
    } catch {
    }
  }
  function handleSubscriptionChange(event, scope) {
    const done = (async () => {
      const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (sameOrigin(client.url, scope.registration.scope)) client.postMessage({ type: SUBSCRIPTION_CHANGE_MESSAGE });
      }
    })();
    event.waitUntil(done);
    return done;
  }
  function readSettings(global, workerUrl) {
    const settings = { ...global.EYZFlowPushSW ?? {} };
    try {
      const query = new URL(workerUrl).searchParams;
      settings.icon ?? (settings.icon = query.get("icon") ?? void 0);
      settings.badge ?? (settings.badge = query.get("badge") ?? void 0);
      settings.defaultTitle ?? (settings.defaultTitle = query.get("title") ?? void 0);
      if (settings.openLinks === void 0 && query.get("openLinks") === "0") settings.openLinks = false;
    } catch {
    }
    return settings;
  }

  // src/sw/entry.ts
  if (!self.__eyzflowPushInstalled) {
    self.__eyzflowPushInstalled = true;
    const scope = {
      registration: self.registration,
      clients: self.clients,
      pending: pendingOpenStore(self.registration.scope, typeof caches !== "undefined" ? caches : null)
    };
    const settings = () => readSettings(self, self.location.href);
    self.addEventListener("push", (event) => {
      void handlePush(event, scope, settings());
    });
    self.addEventListener("notificationclick", (event) => {
      void handleNotificationClick(event, scope, settings());
    });
    self.addEventListener("message", (event) => {
      if (!isReadyMessage(event.data)) return;
      event.waitUntil(handleReady(event.source, scope));
    });
    if (/\/eyzflow-push-sw\.js$/.test(self.location.pathname)) {
      self.addEventListener("install", () => {
        void self.skipWaiting();
      });
      self.addEventListener("activate", (event) => {
        event.waitUntil(self.clients.claim());
      });
    }
    self.addEventListener("pushsubscriptionchange", (event) => {
      void handleSubscriptionChange(event, scope);
    });
  }
})();
