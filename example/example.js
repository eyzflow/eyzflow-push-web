// The example page's wiring. The access token stays in this page's memory only.
const out = document.getElementById("out");
const show = (value) => {
  out.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
};
const fail = (error) => show(`${error.code ?? "error"}: ${error.message}`);

document.getElementById("setup").addEventListener("submit", (event) => {
  event.preventDefault();
  const token = document.getElementById("token").value.trim();
  EYZFlowPush.init({
    storefrontId: document.getElementById("storefront").value.trim(),
    apiBaseUrl: document.getElementById("api").value.trim(),
    accessToken: async () => token || null,
    // Only the delay is set here; everything else comes from the storefront's Prompt card in the dashboard.
    // Open the page with ?eyzflow_prompt_preview=<token> to try a dashboard preview link.
    prompt: { delayMs: 500 },
    onOpen: ({ campaignId, journeyId, journeyStepId, link }) =>
      show(campaignId ? `Opened campaign ${campaignId} with link ${link}` : `Opened journey ${journeyId} step ${journeyStepId} with link ${link}`),
    onError: fail,
  }).then(show, fail);
});

const on = (id, run) => document.getElementById(id).addEventListener("click", () => run().then(show, fail));
on("prompt", () => EYZFlowPush.showPrompt({ force: true }));
// With "When: after an app moment" set to first_play in the dashboard, this shows the prompt.
on("moment", () => EYZFlowPush.promptMoment("first_play").then((shown) => (shown ? "Shown for first_play." : "Not shown: the trigger is not the first_play moment, or the prompt cannot show now.")));
// enable() is called straight from the click, so the browser shows its own prompt.
on("enable", () => EYZFlowPush.enable());
on("consent-yes", () => EYZFlowPush.setConsent(true));
on("consent-no", () => EYZFlowPush.setConsent(false));
on("disable", () => EYZFlowPush.disable());
on("signout", () => EYZFlowPush.signOut().then(() => "Signed out: this device's token was removed."));
on("state", () => EYZFlowPush.getState());

show(EYZFlowPush.isSupported());
