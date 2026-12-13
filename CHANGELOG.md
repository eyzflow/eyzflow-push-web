# Changelog

## 0.2.0 (2026-12-13)

Opens and revenue.

- Reports notification opens to the EYZFlow API (`POST push-opens`) with the viewer's access token and
  `x-device-id`, so campaigns and journeys get revenue credit. Campaign pushes send `{ campaign_id }`, journey pushes
  `{ journey_id, journey_step_id }`; a push with neither is not reported.
- An open while nobody is signed in waits in storage until a viewer signs in (`init()` or `sync()`), for at most 24
  hours. Each campaign or journey step is sent once. A failed report is tried once more, then dropped; failures never
  break the page and go to `onError`.
- `onOpen` also gets `journeyId` and `journeyStepId`, next to `campaignId`.
- `eyzflow-push-sw.js`: a click that opens a page of the site adds `eyz_push_campaign`, or `eyz_push_journey` and
  `eyz_push_step`, to its address (the link's own query and hash are kept); the library reads them, reports the open
  and removes them from the address bar. Links to other sites get no ids. Journey pushes are tagged by journey and
  step. Replace the worker on your site when you update.
- `PushApiClient.reportOpen()`, `pushRefFrom`, `OPEN_QUERY_PARAMS` and `PENDING_OPEN_MAX_AGE_MS` are exported.
- Script tag from jsDelivr at the `v0.2.0` tag; the GitHub release carries `eyzflow-push.min.js` and
  `eyzflow-push-sw.js`. On npm as `@eyzflow/push-web` 0.2.0.

## 0.1.0 (2026-12-12)

First version.

- `EYZFlowPush.init()` for one storefront, with the viewer's access token from an async provider.
- Soft prompt with "Allow" and "Not now" before the browser's own prompt: words and colours can be changed, follows
  dark mode and reduced motion, works with the keyboard and screen readers, stays away for 30 days (configurable)
  after "Not now", never shows when notifications are blocked.
- `enable()`, `sync()`, `setConsent()`, `getState()`, `disable()`, `signOut()`, `showPrompt()`, `isSupported()`.
- Subscribes with the storefront's VAPID key from push-config and subscribes again when the key changes.
- Registers again when the browser replaces the subscription, and when the backend has no token for the signed-in
  viewer on this device (another viewer signed in on the same browser, or the token was dropped).
- Sends `x-device-id` from `localStorage["eyzflow.deviceId"]`, the id the EYZFlow web player uses.
- Reports browsers without push, including iPhone and iPad outside a Home Screen web app or before iOS 16.4.
- `eyzflow-push-sw.js`: shows notifications, focuses or opens the link on click and calls `onOpen` in the page, also
  in a page the click opened when no page of the site was open.
- ESM build with type declarations, and a minified script-tag build that defines `window.EYZFlowPush`.
- `prepare` builds `dist/`, so installing from git gives a working package.
- Released on GitHub with `eyzflow-push.min.js` and `eyzflow-push-sw.js`; the script-tag build is served by jsDelivr
  from the `v0.1.0` tag. Not on npm yet.
