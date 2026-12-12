# Changelog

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
