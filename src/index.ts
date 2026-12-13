import { EYZFlowPushClient, type EYZFlowPushOptions, type EYZFlowPushState, type PushEnv } from "./client";
import { EYZFlowPushError } from "./errors";
import { detectSupport, type SupportInfo } from "./support";

export { EYZFlowPushClient, DEFAULT_SERVICE_WORKER_PATH, PROMPT_PREVIEW_PARAM, browserEnv } from "./client";
export type { EYZFlowPushOptions, EYZFlowPushState, PushEnv, PromptRenderContext, PromptRenderResult } from "./client";
export { PushApiClient, buildWebPushBody, DEFAULT_API_BASE_URL } from "./api";
export type { PushConfig, PromptPreview, ViewerPushState, RegisterWebPushBody, WebPushSubscriptionJSON, PushApiOptions, FetchLike } from "./api";
export { EYZFlowPushError, isEYZFlowPushError } from "./errors";
export type { EYZFlowPushErrorCode } from "./errors";
export { getDeviceId, DEVICE_ID_KEY } from "./device-id";
export type { KeyValueStore } from "./device-id";
export { base64UrlToUint8Array } from "./base64url";
export { detectSupport } from "./support";
export type { SupportInfo, UnsupportedReason } from "./support";
export { DEFAULT_TEXTS, DEFAULT_COLORS } from "./prompt";
export type { PromptOptions, PromptTexts, PromptColors, PromptPosition } from "./prompt";
export { isSafePromptColor, resolvePrompt } from "./prompt-settings";
export type {
  PromptTrigger,
  PromptStyle,
  PromptBlock,
  DashboardPrompt,
  DashboardPromptColors,
  PromptByPlatform,
  ResolvedPrompt,
} from "./prompt-settings";
export { mountPromptPreview, PROMPT_PREVIEW_ATTRIBUTE } from "./preview";
export type { PromptPreviewOptions } from "./preview";
export type { PushOpenEvent, PushData, PushRef } from "./messages";
export { OPEN_QUERY_PARAMS, pushRefFrom } from "./messages";
export { PENDING_OPEN_MAX_AGE_MS } from "./opens";

export const VERSION = "0.3.0";

/** The public API, the same as window.EYZFlowPush in the script-tag build. */
export interface EYZFlowPushApi {
  readonly version: string;
  /** Sets the library up for one storefront. Call once per page; calling again replaces the earlier setup. */
  init(options: EYZFlowPushOptions): Promise<EYZFlowPushState>;
  /** Asks for permission and subscribes. Call it straight from a click. */
  enable(options?: { marketingOptIn?: boolean }): Promise<EYZFlowPushState>;
  /** Shows the soft prompt when it makes sense; resolves whether it was shown. */
  showPrompt(options?: { force?: boolean }): Promise<boolean>;
  /** An app moment happened (e.g. "first_play"): shows the prompt when its trigger is that moment. */
  promptMoment(name: string): Promise<boolean>;
  /** Registers this device when the subscription changed or the backend lacks it for the signed-in viewer; `force` always. */
  sync(options?: { force?: boolean }): Promise<EYZFlowPushState>;
  /** The viewer's answer to news and offers as notifications. */
  setConsent(marketingOptIn: boolean): Promise<EYZFlowPushState>;
  getState(): Promise<EYZFlowPushState>;
  /** Unsubscribes and removes this device's token. */
  disable(): Promise<EYZFlowPushState>;
  /** Removes this device's token for the viewer signing out. */
  signOut(): Promise<void>;
  /** Whether this browser can take web push, and why not. Works before init. */
  isSupported(): SupportInfo;
}

/** Makes an independent EYZFlowPush. The env argument is for tests. */
export function createEYZFlowPush(env?: PushEnv): EYZFlowPushApi {
  let client: EYZFlowPushClient | null = null;
  const current = (): EYZFlowPushClient => {
    if (!client) throw new EYZFlowPushError("not_initialized", "Call EYZFlowPush.init() first.");
    return client;
  };
  const call = <T>(run: (c: EYZFlowPushClient) => Promise<T>): Promise<T> => {
    try {
      return run(current());
    } catch (error) {
      return Promise.reject(error);
    }
  };
  return {
    version: VERSION,
    init(options) {
      try {
        client?.destroy();
        client = new EYZFlowPushClient(options, env);
        return client.start();
      } catch (error) {
        return Promise.reject(error);
      }
    },
    enable: (options) => call((c) => c.enable(options)),
    showPrompt: (options) => call((c) => c.showPrompt(options)),
    promptMoment: (name) => call((c) => c.promptMoment(name)),
    sync: (options) => call((c) => c.sync(options)),
    setConsent: (value) => call((c) => c.setConsent(value)),
    getState: () => call((c) => c.getState()),
    disable: () => call((c) => c.disable()),
    signOut: () => call((c) => c.signOut()),
    isSupported: () => client?.support ?? env?.support ?? detectSupport(),
  };
}

/** The page's EYZFlowPush. */
export const EYZFlowPush: EYZFlowPushApi = createEYZFlowPush();
export default EYZFlowPush;
