# @eyzflow/push-web

Web push notifications for EYZFlow storefront websites.

The library asks signed-in viewers whether they want notifications, subscribes the browser with the storefront's
VAPID key, registers the subscription with the EYZFlow API, records the viewer's marketing consent, and ships a service
worker that shows campaigns and handles clicks.

- A soft prompt ("Get news and offers as notifications?") comes before the browser's own prompt.
- Only signed-in viewers are registered. Anonymous visitors are never registered.
- Sends the same `x-device-id` as the EYZFlow web player, so a device counts once.
- Reports when a viewer opens a notification, so campaigns and journeys get revenue credit.
- It never logs access tokens, subscription endpoints or keys.

## Requirements

- A storefront with Web Push set up in the EYZFlow dashboard (see [Storefront setup](#storefront-setup)).
- The site is served over https. `localhost` also works, for development.
- A way to get the signed-in viewer's EYZFlow access token in the page.
- Browsers: current Chrome, Edge, Firefox and Safari (macOS 13 or later). On iPhone and iPad, push works only in a web
  app added to the Home Screen, on iOS/iPadOS 16.4 or later. `isSupported()` tells you which case applies.
- Node.js 20 or later to build from source.

## Install

With a script tag, which defines `window.EYZFlowPush`:

```html
<script src="https://cdn.jsdelivr.net/gh/eyzflow/eyzflow-push-web@v0.3.1/dist/eyzflow-push.min.js"></script>
```

From npm:

```sh
npm install @eyzflow/push-web
```

Or from git (the `prepare` script builds `dist/` during the install):

```sh
npm install github:eyzflow/eyzflow-push-web#v0.3.1
```

### Serve the service worker

The browser needs the service worker from your own origin, so it cannot come from a CDN. Put `eyzflow-push-sw.js` at
the root of your site, so it is served at `/eyzflow-push-sw.js`:

- With the script tag: download `eyzflow-push-sw.js` from the
  [v0.3.1 release](https://github.com/eyzflow/eyzflow-push-web/releases/tag/v0.3.1) and serve it from your site.
- With npm: copy `node_modules/@eyzflow/push-web/dist/eyzflow-push-sw.js`.

Use the worker from the same version as the library, and replace it when you update. Coming from 0.1.0, replace
`eyzflow-push-sw.js` too: since 0.2.0 the worker puts the push's ids into the page a click opens (see
[Opens and revenue](#opens-and-revenue)). The 0.3.x worker is the same as 0.2.0.

If your site already has a service worker, do not register a second one at the same scope. Load this one into yours
instead:

```js
// In your own service worker
importScripts("/eyzflow-push-sw.js");
```

and pass `serviceWorkerPath: "/your-sw.js"` to `init()`.

The worker can take an icon, a badge and a default title, either on its URL
(`/eyzflow-push-sw.js?icon=/icon-192.png&badge=/badge-72.png&title=My%20Shop`) or, for an imported worker, before
`importScripts`:

```js
self.EYZFlowPushSW = { icon: "/icon-192.png", badge: "/badge-72.png", defaultTitle: "My Shop" };
importScripts("/eyzflow-push-sw.js");
```

## Storefront setup

This is done once per storefront, in the EYZFlow dashboard under the storefront's Push settings.

**Website (this library): VAPID.**

1. Make a VAPID key pair in the Push settings. The backend keeps the private key; the website reads the public key
   from the API by itself.
2. Set the contact (subject), a `mailto:` address or an https URL of yours. Push services use it to reach you.
3. Making a new key pair later ends every browser subscription made with the old one. The library notices the new key
   and subscribes again on the viewer's next visit.

**Apps (not needed for the website): Firebase and APNs.** The iOS and Android apps use Firebase Cloud Messaging:

1. One Firebase project per storefront, with the iOS and Android apps added to it.
2. In Firebase, under Cloud Messaging, upload an APNs authentication key (.p8) from your Apple developer account, so
   Firebase can reach iPhones and iPads.
3. Make a service account key for the Firebase project and paste it into the storefront's Push settings.

## Quick start

```js
import EYZFlowPush from "@eyzflow/push-web";

await EYZFlowPush.init({
  storefrontId: "YOUR-STOREFRONT-ID",
  // The signed-in viewer's access token, or null. Called before each request, so it may refresh the token.
  accessToken: async () => (await auth.currentSession())?.accessToken ?? null,
  locale: "de",
  onOpen: ({ campaignId, journeyId, journeyStepId, link }) => {
    analytics.track("push_open", { campaignId, journeyId, journeyStepId });
  },
  onError: (error) => console.warn("Push:", error.code),
});
```

That is all most sites need. After `init()`:

- When a viewer is signed in and has not been asked yet, the soft prompt slides in after 3 seconds. "Allow" asks the
  browser for permission, subscribes and registers the device. "Not now" keeps it away for 30 days.
- When the viewer already allowed notifications, `init()` makes sure the backend has this device for the signed-in
  viewer, and registers it when it does not.

Call `init()` once on every page load. Call `EYZFlowPush.sync()` after a viewer signs in without a page load.

To show your own button instead of the soft prompt:

```js
await EYZFlowPush.init({ storefrontId, accessToken, prompt: { auto: false } });

button.addEventListener("click", () => {
  // Call enable() straight from the click: the browser only shows its prompt for a user's click.
  EYZFlowPush.enable({ marketingOptIn: true }).then(updateUi, showError);
});
```

## Prompt settings from the dashboard

The team can set the soft prompt up without a release of your site, in the EYZFlow dashboard under the storefront's
Push page, in the Prompt card. The library reads these settings from push-config (`prompt_by_platform.web`) on every
page load:

| Setting | What it does |
|---|---|
| On/off | Off: no automatic prompt. `showPrompt()` from your own button still works. |
| When | After a number of seconds, after an app moment (see [App moments](#app-moments-promptmoment)), or only from your own button (`showPrompt()`). |
| Days after "Not now" | How long the prompt stays away after "Not now". |
| "Allow" also means yes to news and offers | Whether "Allow" also records the viewer's marketing consent (`asksConsent`). |
| Style | The standard popup, or a custom content block your site draws (see [Custom block](#custom-block-renderprompt)). |
| Position, texts, colours | For the standard popup. Texts per language; colours for light and dark mode. |

Which wins:

1. Options you pass in code (`prompt: { ... }`) win, field by field. `prompt: false` still turns the prompt off,
   and `prompt: { auto: false }` still means "only from my own button".
2. Then the dashboard's settings.
3. Then the built-in defaults (after 3 seconds, 30 days, bottom right, the English texts below).

So to let the team decide, pass nothing (or only what you want to fix) under `prompt`.

- **Texts** are picked for the `locale` option, else the page's `<html lang>`, else the browser's language: the exact
  locale (`de-AT`), then its language (`de`), then `en`. A text left empty in the dashboard uses the built-in one.
- **Colours** from the dashboard are checked before they go into the popup's styles: only plain colours (`#rgb`,
  `#rrggbb`, with or without alpha, `rgb()`, `rgba()`, `hsl()`, `hsla()` with numbers, or a colour name) that the
  browser accepts (`CSS.supports("color", value)`) are used; any other value is dropped and the default is used.
  Colours you pass in code are your own and used as they are (`var(--brand)` works there).
- A saved change reaches sites within about two minutes (push-config is cached for a minute at the edge).

### App moments: `promptMoment()`

With "When: after an app moment", the prompt waits until your site says the moment happened, for example after the
first film started:

```js
player.addEventListener("play", () => {
  EYZFlowPush.promptMoment("first_play");
}, { once: true });
```

`promptMoment(name)` shows the prompt (with the same checks as `showPrompt()`, including "Not now") only when the
trigger is "moment" and `name` is the moment set in the dashboard. Otherwise it does nothing, so you can call it for
every moment your site knows. It resolves whether the prompt was shown. In code, `prompt: { trigger: "moment",
moment: "first_play" }` sets the same.

### Custom block: `renderPrompt`

With "Style: Custom block", the team picks one of the storefront's content blocks (a prompt template from CMS >
Blocks), and your site draws it in its own design. Pass `renderPrompt` to `init()`:

```js
await EYZFlowPush.init({
  storefrontId,
  accessToken,
  renderPrompt: ({ block, locale, allow, later, preview }) => {
    const content = block.content[locale] ?? block.content[locale.split("-")[0]] ?? block.content.en;
    if (!content) return false; // the standard popup is shown instead
    const element = myDesign.renderPromptBlock(block.template_key, content);
    // Call allow() straight from the click: the browser only shows its prompt for a user's click.
    element.querySelector(".allow").addEventListener("click", allow);
    element.querySelector(".later").addEventListener("click", later);
    document.body.append(element);
    return () => element.remove(); // called when the prompt closes
  },
});
```

- `block` is the content block as the public `/content-blocks` endpoint returns it: `id`, `template_key`,
  `block_group` and `content` per locale with the template's placeholders (`pp_01` Card, `pp_02` Banner, `pp_03`
  Large: `headline`, `body`, `image`, `allow_label`, `later_label`).
- `allow()` asks the browser for permission, subscribes, registers, and records consent when the dashboard says
  "Allow" means yes to news and offers. `later()` keeps the prompt away for the dashboard's days. Either one closes
  the block (your returned function is called). Only the first answer counts.
- Return `false`, or throw, to get the standard popup instead. Without `renderPrompt`, or when the block was deleted
  or unpublished, the standard popup is shown with the dashboard's texts and colours.
- Prompt blocks are shown to everyone who gets the prompt; a block's visibility rules do not apply to them.

### Preview links

"Preview on site" in the dashboard opens your site with `?eyzflow_prompt_preview=<token>` in the address. `init()`
sees it, fetches the draft settings (`GET push-prompt-preview`) and shows the prompt at once, whether or not anyone
is signed in, notifications are allowed, or "Not now" was clicked. In a preview, "Allow" and "Not now" (and Escape)
only close the prompt: nothing is asked, registered, recorded or snoozed, and `renderPrompt` gets `preview: true`.
The automatic prompt is not planned on such a page. A link works for an hour; a wrong or expired token shows nothing.
`prompt: false` in code also turns previews off.

### Preview in a settings page: `mountPromptPreview`

For the dashboard (or any settings page), `mountPromptPreview` draws the standard popup inside an element, with the
same markup and CSS as on a site:

```js
import { mountPromptPreview } from "@eyzflow/push-web";

const unmount = mountPromptPreview(frameElement, {
  texts: { title: "Neuigkeiten?", body: "", allow: "Ja", later: "Nicht jetzt" }, // empty = default
  colors: { accent: "#4f46e5", dark_accent: "#818cf8" }, // dashboard (snake_case) or camelCase keys
  position: "bottom-right",
  theme: "light", // or "dark"
});
// Later, or before mounting again with new settings:
unmount();
```

It is drawn in a shadow root on a child of the element, placed inside the element (not the viewport, so a phone
frame shows it as a phone would), at once, without animation, and not interactive (hidden from screen readers and
out of the tab order). The element is made `position: relative` while the preview is mounted, when it was static.
Unsafe colours are dropped as on a site.

## Consent

In the EU, marketing notifications need the viewer's own yes. That is a separate question from the browser's
permission prompt, and the library never assumes it.

- The soft prompt asks "Get news and offers as notifications?". When the viewer clicks "Allow", the library records
  their yes with the registration. If your texts ask only about notifications, set `prompt: { asksConsent: false }`
  and ask the consent question yourself.
- `enable({ marketingOptIn })` records the answer with the registration. Leave it out to keep the earlier answer. A new
  device starts with no consent.
- `setConsent(true | false)` changes the answer later, for example from an account settings page:

```js
const state = await EYZFlowPush.getState();
checkbox.checked = state.marketingOptIn === true;

checkbox.addEventListener("change", async () => {
  await EYZFlowPush.setConsent(checkbox.checked);
});
```

A viewer who signs in on a browser someone else used does not inherit that person's answer.

## Sign-out

Call `signOut()` while the viewer's access token still works, before you clear the session:

```js
await EYZFlowPush.signOut();
await auth.signOut();
```

This removes the device's token for that viewer, so they get no more notifications here. The browser stays
subscribed. When the next viewer signs in, `init()` or `sync()` registers the device for them.

To turn notifications off for good on this device (a "Turn off notifications" switch), call `disable()`. It also
unsubscribes the browser.

If a session ends without `signOut()`, for example because it expired, the next `init()` or `sync()` with another
viewer's token still registers the device for the new viewer.

## Tap handling

When a viewer clicks a notification, the service worker:

1. focuses a tab that already shows the notification's link, or else opens the link in a new window. A link that is
   not http(s), such as an app's own link, or no link at all, opens the site's start page;
2. calls your `onOpen` with `{ campaignId, journeyId, journeyStepId, link, data }` in the page the click focused or
   opened. A campaign push has `campaignId`; a journey push has `journeyId` and `journeyStepId`; the others are `null`. A page opened by the
   click gets it once it has called `init()`, also when no page of the site was open before. A click is handed over
   for up to 2 minutes.

A link to another site opens there, and only pages of your site that are already open are told. When none is open,
`onOpen` does not run for that click: browsers do not let the worker talk to another site's pages. Use links to your
own site, or `?openLinks=0`, when every click must reach `onOpen`.

To handle the link yourself, for example with your router, serve the worker with `?openLinks=0`. Then a click only
brings the site forward, and `onOpen` gets the link:

```js
onOpen: ({ link }) => {
  if (link) router.push(new URL(link, location.href).pathname);
},
```

## Opens and revenue

Opens are reported automatically. When a viewer taps or clicks a notification, the library tells the EYZFlow API which
campaign or journey step it came from (`POST /v1/content/storefront/{storefrontId}/push-opens`, with the viewer's
access token and `x-device-id`). This is what gives campaigns and journeys revenue credit in EYZFlow. You do not need
to call anything for it.

- **Signed in:** the open is sent once, right away. Opening the same campaign or journey step again is not sent again.
- **Signed out:** the open waits in `localStorage` until a viewer signs in on this site, then goes out from `init()`
  or `sync()`. Call `sync()` after a sign-in without a page load, as for registration. An open nobody signs in for
  within 24 hours is dropped.
- **Failures** never break the page or the link: a report that fails is tried once more about 30 seconds later (or at
  the next `init()` or `sync()`), then dropped. Errors go to `onError`.
- **A click that opens a page:** the service worker cannot call the API itself, because it has no access token. It
  opens your page with the push's ids added to the address, as `eyz_push_campaign`, or `eyz_push_journey` and
  `eyz_push_step`, keeping the link's own query and hash. `init()` on that page reads them, sends the open, and takes
  them out of the address bar again (`history.replaceState`). A tab that was already open is told by a message instead.
- **Links to another site** do not get the ids. Such an open is reported only when a page of your site is open and
  running `init()`. Use links to your own site to count every open.

Only pushes from EYZFlow carry the ids: a campaign push has `campaign_id`, a journey push `journey_id` and
`journey_step_id` in its data. A push with neither is not reported.

## API reference

`EYZFlowPush` is the default export, also `window.EYZFlowPush` in the script-tag build. Every method returns a promise.
Errors are `EYZFlowPushError` with a `code` (see below).

| Method | What it does |
|---|---|
| `init(options)` | Sets the library up for one storefront and returns the state. Calling it again replaces the earlier setup. |
| `enable({ marketingOptIn? })` | Asks the browser for permission, subscribes and registers. Call it from a click. |
| `showPrompt({ force? })` | Shows the soft prompt when it makes sense. `force` ignores "Not now". Resolves whether it was shown. |
| `promptMoment(name)` | An app moment happened; shows the prompt when its trigger is that moment. Resolves whether it was shown. |
| `sync({ force? })` | Registers the device when the subscription changed or the backend lacks it for the signed-in viewer, and sends opens that waited for a sign-in. `force` always registers. |
| `setConsent(boolean)` | Records the viewer's answer to news and offers. Registers first when needed. |
| `getState()` | What the browser and the backend know now (below). |
| `signOut()` | Removes this device's token for the viewer signing out. |
| `disable()` | Unsubscribes the browser and removes the token. |
| `isSupported()` | `{ supported, reason, ios }`. Works before `init()`. |
| `version` | The library version. |

`init` options:

| Option | Default | |
|---|---|---|
| `storefrontId` | required | The storefront's id from the EYZFlow dashboard. |
| `accessToken` | required | `() => string \| null` or a promise of one: the signed-in viewer's access token. |
| `apiBaseUrl` | `https://api.eyzflow.com` | |
| `serviceWorkerPath` | `/eyzflow-push-sw.js` | Your own worker, when it imports ours. |
| `serviceWorkerScope` | `/` | |
| `deviceId` | `localStorage["eyzflow.deviceId"]` | Your own device id. Otherwise the player's, or a new UUID that is stored. |
| `locale` | the viewer's profile language | Language of the notifications, e.g. `"de"`. |
| `onOpen` | | `({ campaignId, journeyId, journeyStepId, link, data }) => void`, see [Tap handling](#tap-handling). The open is reported by the library, see [Opens and revenue](#opens-and-revenue). |
| `onError` | | Errors from background work (automatic sync, the prompt). Calls you make reject instead. |
| `prompt` | `{}` | `false` turns the soft prompt off. Else `{ auto, trigger, delayMs, moment, snoozeDays, asksConsent, position, texts, colors }`; what you leave out comes from the [dashboard](#prompt-settings-from-the-dashboard). |
| `renderPrompt` | | `({ block, locale, allow, later, preview }) => false \| void \| (() => void)`: draws a custom prompt block, see [Custom block](#custom-block-renderprompt). |

`texts` takes `title`, `body`, `allow` and `later`. `colors` takes `background`, `text`, `mutedText`, `accent`,
`accentText`, `border` and the same names starting with `dark` for dark mode.

State (`getState()` and most methods):

| Field | |
|---|---|
| `supported`, `unsupportedReason` | Whether this browser can take web push, and why not. |
| `permission` | `"default"`, `"granted"`, `"denied"` or `"unsupported"`. |
| `subscribed` | The browser has a push subscription. |
| `signedIn` | `accessToken()` gave a token. |
| `registered` | The backend has this device for the viewer. `null` when unknown. |
| `marketingOptIn` | The viewer's consent on this device. `null` when unknown. |
| `configured` | The storefront has Web Push set up. `null` when unknown. |

Error codes: `not_initialized`, `unsupported`, `not_signed_in`, `auth` (401 or 403: the token was refused; the library
does not retry), `permission_denied`, `permission_dismissed`, `subscribe_failed`, `service_worker_failed`, `network`,
`http`, and the API's own codes as they come: `push_not_configured`, `no_push_token`, `invalid_endpoint`,
`unknown_push_service`, `invalid_subscription_keys`, `token_required`.

Also exported for advanced use: `createEYZFlowPush`, `EYZFlowPushClient`, `PushApiClient` (with `reportOpen`),
`getDeviceId`, `detectSupport`, `isEYZFlowPushError`, `pushRefFrom`, `OPEN_QUERY_PARAMS`, `PENDING_OPEN_MAX_AGE_MS`,
`mountPromptPreview`, `resolvePrompt` (code options + dashboard settings + locale → the prompt as it will behave),
`isSafePromptColor`, `PROMPT_PREVIEW_PARAM`, `PROMPT_PREVIEW_ATTRIBUTE` and the types (`PromptRenderContext`,
`PromptBlock`, `DashboardPrompt`, `DashboardPromptColors`, `PromptByPlatform`, `PromptPreviewOptions`, ...).

## Troubleshooting

- **The prompt never shows.** It shows only when a viewer is signed in, the storefront has Web Push set up, the browser
  has not been asked yet and "Not now" was not clicked in the last 30 days (or the dashboard's days). Check the
  dashboard's Prompt card too: it may be off, wait for an app moment you never call `promptMoment()` for, or be
  "only from the app's own button". Check `getState()`; call `showPrompt({ force: true })` to test, or use "Preview on
  site".
- **`permission` is `"denied"`.** The viewer blocked notifications. Only they can change that, in the browser's site
  settings. The library does not ask again.
- **`push_not_configured`.** The storefront has no VAPID keys yet. See [Storefront setup](#storefront-setup).
- **`service_worker_failed`.** `/eyzflow-push-sw.js` is not served from your origin, or not as JavaScript. Open the URL
  in the browser to check.
- **`auth`.** The access token was refused. Check that `accessToken()` returns the current viewer's EYZFlow token.
- **Nothing on iPhone.** Add the site to the Home Screen and open it from there. iOS/iPadOS 16.4 or later.
- **Notifications stopped after new keys were made.** Expected: old subscriptions end. Viewers subscribe again on
  their next visit.
- **To try it locally:** `npm run example` serves an example page at `http://localhost:8080`.

## License

MIT. See [LICENSE](LICENSE).
