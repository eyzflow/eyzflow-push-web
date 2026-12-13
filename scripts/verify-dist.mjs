// Checks the built files: they exist, the script-tag bundle defines window.EYZFlowPush in a browser-like window,
// the ESM build exports the API, and the service worker is a plain script.
import { existsSync, readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { Script } from "node:vm";
import { JSDOM } from "jsdom";

const files = ["dist/index.js", "dist/index.d.ts", "dist/eyzflow-push.min.js", "dist/eyzflow-push-sw.js"];
let failed = false;
const fail = (message) => {
  console.error(`FAIL ${message}`);
  failed = true;
};
const pass = (message) => console.log(`ok   ${message}`);

for (const file of files) {
  if (existsSync(file) && statSync(file).size > 0) pass(`${file} (${statSync(file).size} bytes)`);
  else fail(`${file} is missing`);
}

const iife = readFileSync("dist/eyzflow-push.min.js", "utf8");
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://shop.test/", runScripts: "outside-only" });
dom.window.eval(iife);
const api = dom.window.EYZFlowPush;
if (!api) fail("window.EYZFlowPush is not defined");
else {
  for (const name of ["init", "enable", "showPrompt", "promptMoment", "sync", "setConsent", "getState", "disable", "signOut", "isSupported"]) {
    if (typeof api[name] !== "function") fail(`window.EYZFlowPush.${name} is not a function`);
  }
  if (api.version !== JSON.parse(readFileSync("package.json", "utf8")).version) fail("window.EYZFlowPush.version does not match package.json");
  const support = api.isSupported();
  if (support.supported !== false || support.reason !== "no_service_worker") fail(`unexpected support in jsdom: ${JSON.stringify(support)}`);
  const state = await api.init({ storefrontId: "sf-1", accessToken: async () => null });
  if (state.supported !== false || state.permission !== "unsupported") fail(`unexpected state: ${JSON.stringify(state)}`);
  if (!failed) pass(`window.EYZFlowPush ${api.version} defined; init in a browser without push reports ${state.unsupportedReason}`);
}

const esm = await import(pathToFileURL(resolve("dist/index.js")).href);
for (const name of ["EYZFlowPush", "createEYZFlowPush", "EYZFlowPushClient", "PushApiClient", "EYZFlowPushError", "getDeviceId", "detectSupport", "mountPromptPreview", "resolvePrompt", "isSafePromptColor"]) {
  if (!(name in esm)) fail(`ESM build does not export ${name}`);
}
if (esm.default !== esm.EYZFlowPush) fail("ESM default export is not EYZFlowPush");
if (!failed) pass("ESM build exports the API");

const sw = readFileSync("dist/eyzflow-push-sw.js", "utf8");
try {
  new Script(sw, { filename: "eyzflow-push-sw.js" });
  if (/^\s*(export|import)\s/m.test(sw)) fail("the service worker has module syntax; importScripts needs a classic script");
  else pass("eyzflow-push-sw.js is a classic script");
} catch (error) {
  fail(`the service worker does not parse as a classic script: ${error.message}`);
}

if (failed) process.exit(1);
