import { EYZFlowPushError } from "./errors";
import type { PushRef } from "./messages";
import { parsePromptByPlatform, type PromptByPlatform } from "./prompt-settings";

export const DEFAULT_API_BASE_URL = "https://api.eyzflow.com";

/** GET push-config. */
export interface PushConfig {
  web_push_public_key: string | null;
  fcm_enabled: boolean;
  /** The prompt settings from the dashboard, per platform. Null when the team never saved any. */
  prompt_by_platform: PromptByPlatform | null;
}

/** GET push-prompt-preview: the draft prompt settings a preview link shows. */
export interface PromptPreview {
  prompt_by_platform: PromptByPlatform | null;
}

/** What the backend knows about this viewer on this device. */
export interface ViewerPushState {
  registered: boolean;
  marketing_opt_in: boolean;
}

/** PushSubscription.toJSON(), the part the backend reads. */
export interface WebPushSubscriptionJSON {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface RegisterWebPushBody {
  provider: "web_push";
  subscription: WebPushSubscriptionJSON;
  locale?: string;
  platform?: string;
  marketing_opt_in?: boolean;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface PushApiOptions {
  storefrontId: string;
  apiBaseUrl?: string;
  /** The signed-in viewer's access token, or null when nobody is signed in. Called before every request. */
  accessToken: () => Promise<string | null> | string | null;
  /** The id sent as x-device-id. */
  deviceId: () => string;
  fetch?: FetchLike;
}

/**
 * Builds the body of PUT push-token for a browser subscription. Leaves out `marketing_opt_in` unless the caller
 * gives an answer, so registering again never changes the viewer's consent.
 */
export function buildWebPushBody(
  subscription: { endpoint?: string | null; keys?: Record<string, string> | null },
  options: { locale?: string | null; marketingOptIn?: boolean } = {},
): RegisterWebPushBody {
  const endpoint = subscription.endpoint;
  const p256dh = subscription.keys?.p256dh;
  const auth = subscription.keys?.auth;
  if (!endpoint || !p256dh || !auth) {
    throw new EYZFlowPushError("invalid_subscription_keys", "The browser gave a subscription without an endpoint or keys.");
  }
  const body: RegisterWebPushBody = { provider: "web_push", subscription: { endpoint, keys: { p256dh, auth } }, platform: "web" };
  if (options.locale) body.locale = options.locale;
  if (typeof options.marketingOptIn === "boolean") body.marketing_opt_in = options.marketingOptIn;
  return body;
}

/** The storefront push endpoints of the EYZFlow API. Never logs tokens or subscription keys. */
export class PushApiClient {
  private readonly base: string;

  constructor(private readonly options: PushApiOptions) {
    const root = (options.apiBaseUrl ?? DEFAULT_API_BASE_URL).replace(/\/+$/, "");
    this.base = `${root}/v1/content/storefront/${encodeURIComponent(options.storefrontId)}`;
  }

  /** The storefront's push setup. No sign-in needed. */
  async getConfig(): Promise<PushConfig> {
    const response = await this.send(`${this.base}/push-config`, { method: "GET", headers: { Accept: "application/json" } });
    const body = (await readJson(response)) as (Partial<Record<keyof PushConfig, unknown>> & Record<string, unknown>) | null;
    return {
      web_push_public_key: typeof body?.web_push_public_key === "string" && body.web_push_public_key ? body.web_push_public_key : null,
      fcm_enabled: body?.fcm_enabled === true,
      prompt_by_platform: parsePromptByPlatform(body?.prompt_by_platform),
    };
  }

  /**
   * The draft prompt settings behind a preview link (`?eyzflow_prompt_preview=<token>`). No sign-in needed. Null
   * when the token is wrong or expired (404).
   */
  async getPromptPreview(token: string): Promise<PromptPreview | null> {
    const url = `${this.base}/push-prompt-preview?token=${encodeURIComponent(token)}`;
    let response: Response;
    try {
      response = await this.send(url, { method: "GET", headers: { Accept: "application/json" }, cache: "no-store" });
    } catch (error) {
      if (error instanceof EYZFlowPushError && error.status === 404) return null;
      throw error;
    }
    const body = (await readJson(response)) as { prompt_by_platform?: unknown } | null;
    return { prompt_by_platform: parsePromptByPlatform(body?.prompt_by_platform) };
  }

  /** PUT push-token: saves this device's subscription. Call again whenever the subscription changes. */
  register(body: RegisterWebPushBody): Promise<ViewerPushState> {
    return this.authed("PUT", "/push-token", body).then(toState);
  }

  /** PUT push-token/consent. 404 `no_push_token` when the device has not registered yet. */
  setConsent(marketingOptIn: boolean): Promise<ViewerPushState> {
    return this.authed("PUT", "/push-token/consent", { marketing_opt_in: marketingOptIn }).then(toState);
  }

  /** GET push-token. */
  getState(): Promise<ViewerPushState> {
    return this.authed("GET", "/push-token").then(toState);
  }

  /** DELETE push-token: on sign-out, or when the viewer turns notifications off. */
  async remove(): Promise<void> {
    await this.authed("DELETE", "/push-token");
  }

  /**
   * POST push-opens: the signed-in viewer opened a push of this campaign or journey step. Gives the campaign or journey
   * revenue credit. Idempotent: a repeat only moves the last-opened time.
   */
  async reportOpen(ref: PushRef): Promise<void> {
    const body = "campaign_id" in ref ? { campaign_id: ref.campaign_id } : { journey_id: ref.journey_id, journey_step_id: ref.journey_step_id };
    await this.authed("POST", "/push-opens", body);
  }

  /** Whether a viewer is signed in right now. */
  async hasAccessToken(): Promise<boolean> {
    return !!(await this.token());
  }

  private async token(): Promise<string | null> {
    const value = await this.options.accessToken();
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }

  private async authed(method: string, path: string, body?: unknown): Promise<unknown> {
    const token = await this.token();
    if (!token) throw new EYZFlowPushError("not_signed_in", "No viewer is signed in: push needs a viewer access token.");
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "x-device-id": this.options.deviceId(),
    };
    const init: RequestInit = { method, headers, cache: "no-store" };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const response = await this.send(`${this.base}${path}`, init);
    if (response.status === 204) return null;
    return readJson(response);
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    const doFetch: FetchLike = this.options.fetch ?? ((input, options) => fetch(input, options));
    let response: Response;
    try {
      response = await doFetch(url, init);
    } catch {
      throw new EYZFlowPushError("network", "The EYZFlow API could not be reached.");
    }
    if (response.ok) return response;
    throw await errorFrom(response);
  }
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function toState(value: unknown): ViewerPushState {
  const body = (value ?? {}) as Partial<ViewerPushState>;
  return { registered: body.registered === true, marketing_opt_in: body.marketing_opt_in === true };
}

/** Reads `{ code, message }` (or `errorCode`) from an error answer; 401 and 403 are auth errors. */
export async function errorFrom(response: Response): Promise<EYZFlowPushError> {
  const body = (await readJson(response).catch(() => null)) as { code?: unknown; errorCode?: unknown; message?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code : typeof body?.errorCode === "string" ? body.errorCode : null;
  const rawMessage = Array.isArray(body?.message) ? body?.message.join("; ") : body?.message;
  const message = typeof rawMessage === "string" && rawMessage ? rawMessage : `The EYZFlow API answered ${response.status}.`;
  if (response.status === 401 || response.status === 403) {
    return new EYZFlowPushError("auth", code ? `${message} (${code})` : "The viewer access token was refused.", response.status);
  }
  return new EYZFlowPushError(code ?? "http", message, response.status);
}
