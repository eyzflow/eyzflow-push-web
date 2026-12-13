import { describe, expect, it } from "vitest";
import { PushApiClient, buildWebPushBody } from "../src/api";
import { EYZFlowPushError } from "../src/errors";
import { json, mockFetch } from "./helpers";

const subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "P256", auth: "AUTH" } };
const base = "https://api.example.test/v1/content/storefront/sf-1";

function client(route: Parameters<typeof mockFetch>[0], token: string | null = "viewer-token") {
  const mock = mockFetch(route);
  const api = new PushApiClient({
    storefrontId: "sf-1",
    apiBaseUrl: "https://api.example.test/",
    accessToken: async () => token,
    deviceId: () => "device-1",
    fetch: mock.fetch,
  });
  return { api, ...mock };
}

async function rejection(promise: Promise<unknown>): Promise<EYZFlowPushError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(EYZFlowPushError);
    return error as EYZFlowPushError;
  }
  throw new Error("expected a rejection");
}

describe("PushApiClient", () => {
  it("uses https://api.eyzflow.com by default", async () => {
    const mock = mockFetch(() => json(200, { web_push_public_key: "K", fcm_enabled: false }));
    const api = new PushApiClient({ storefrontId: "sf 1", accessToken: () => null, deviceId: () => "d", fetch: mock.fetch });
    await api.getConfig();
    expect(mock.calls[0].url).toBe("https://api.eyzflow.com/v1/content/storefront/sf%201/push-config");
  });

  it("reads push-config without sign-in headers", async () => {
    const { api, calls } = client(() => json(200, { web_push_public_key: "BKEY", fcm_enabled: true }), null);
    await expect(api.getConfig()).resolves.toEqual({ web_push_public_key: "BKEY", fcm_enabled: true, prompt_by_platform: null });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${base}/push-config`);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(calls[0].headers["x-device-id"]).toBeUndefined();
  });

  it("reads a missing key as null", async () => {
    const { api } = client(() => json(200, { web_push_public_key: null, fcm_enabled: false }));
    await expect(api.getConfig()).resolves.toEqual({ web_push_public_key: null, fcm_enabled: false, prompt_by_platform: null });
  });

  it("reads the dashboard's prompt settings for the web, dropping unsafe values", async () => {
    const { api } = client(() =>
      json(200, {
        web_push_public_key: "K",
        fcm_enabled: false,
        prompt_by_platform: {
          web: {
            enabled: true,
            trigger: "moment",
            delay_seconds: 9000,
            moment: "first_play",
            snooze_days: 0,
            asks_consent: false,
            style: "block",
            position: "middle",
            texts: { DE: { title: "Neu?", body: "", allow: 5 } },
            colors: { accent: "#ff0000", background: "red;}*{display:none", text: "url(https://x.test/a)" },
            block: { id: "b-1", template_key: "pp_01", block_group: "push_prompt", content: { de: { headline: "Hallo" } } },
          },
          ios: null,
        },
      }),
    );
    const config = await api.getConfig();
    expect(config.prompt_by_platform?.ios).toBeNull();
    expect(config.prompt_by_platform?.android).toBeNull();
    expect(config.prompt_by_platform?.web).toEqual({
      enabled: true,
      trigger: "moment",
      delay_seconds: 600,
      moment: "first_play",
      snooze_days: 1,
      asks_consent: false,
      style: "block",
      position: "bottom-right",
      texts: { de: { title: "Neu?" } },
      colors: { accent: "#ff0000" },
      block: { id: "b-1", template_key: "pp_01", block_group: "push_prompt", content: { de: { headline: "Hallo" } } },
    });
  });

  it("reads a preview link's draft without sign-in and without cache, and null for a wrong token", async () => {
    const { api, calls } = client(
      (call) =>
        call.url.includes("token=good%2Ftoken")
          ? json(200, { prompt_by_platform: { web: { trigger: "manual" } } })
          : json(404, { code: "preview_not_found", message: "No preview." }),
      null,
    );
    const preview = await api.getPromptPreview("good/token");
    expect(preview?.prompt_by_platform?.web?.trigger).toBe("manual");
    expect(calls[0].url).toBe(`${base}/push-prompt-preview?token=good%2Ftoken`);
    expect(calls[0].headers.Authorization).toBeUndefined();
    await expect(api.getPromptPreview("bad")).resolves.toBeNull();
  });

  it("registers with Authorization and x-device-id and the web_push body", async () => {
    const { api, calls } = client(() => json(200, { registered: true, marketing_opt_in: false }));
    const body = buildWebPushBody(subscription, { locale: "de" });
    await expect(api.register(body)).resolves.toEqual({ registered: true, marketing_opt_in: false });
    expect(calls[0]).toMatchObject({ url: `${base}/push-token`, method: "PUT" });
    expect(calls[0].headers.Authorization).toBe("Bearer viewer-token");
    expect(calls[0].headers["x-device-id"]).toBe("device-1");
    expect(calls[0].headers["Content-Type"]).toBe("application/json");
    expect(calls[0].body).toEqual({ provider: "web_push", subscription, locale: "de", platform: "web" });
  });

  it("leaves marketing_opt_in out unless an answer is given", () => {
    const without = buildWebPushBody(subscription);
    expect("marketing_opt_in" in without).toBe(false);
    expect("locale" in without).toBe(false);
    expect(buildWebPushBody(subscription, { marketingOptIn: false }).marketing_opt_in).toBe(false);
    expect(buildWebPushBody(subscription, { marketingOptIn: true }).marketing_opt_in).toBe(true);
  });

  it("refuses a subscription without keys", () => {
    expect(() => buildWebPushBody({ endpoint: "https://x" })).toThrow(EYZFlowPushError);
  });

  it("sends consent", async () => {
    const { api, calls } = client(() => json(200, { registered: true, marketing_opt_in: true }));
    await expect(api.setConsent(true)).resolves.toEqual({ registered: true, marketing_opt_in: true });
    expect(calls[0]).toMatchObject({ url: `${base}/push-token/consent`, method: "PUT", body: { marketing_opt_in: true } });
    expect(calls[0].headers.Authorization).toBe("Bearer viewer-token");
    expect(calls[0].headers["x-device-id"]).toBe("device-1");
  });

  it("reads the state", async () => {
    const { api, calls } = client(() => json(200, { registered: false, marketing_opt_in: false }));
    await expect(api.getState()).resolves.toEqual({ registered: false, marketing_opt_in: false });
    expect(calls[0]).toMatchObject({ url: `${base}/push-token`, method: "GET", body: undefined });
    expect(calls[0].headers.Authorization).toBe("Bearer viewer-token");
  });

  it("deletes the token and takes 204", async () => {
    const { api, calls } = client(() => new Response(null, { status: 204 }));
    await expect(api.remove()).resolves.toBeUndefined();
    expect(calls[0]).toMatchObject({ url: `${base}/push-token`, method: "DELETE" });
    expect(calls[0].headers["x-device-id"]).toBe("device-1");
  });

  it("makes no call when nobody is signed in", async () => {
    for (const token of [null, "", "  "]) {
      const { api, calls } = client(() => json(200, {}), token);
      expect((await rejection(api.register(buildWebPushBody(subscription)))).code).toBe("not_signed_in");
      expect((await rejection(api.setConsent(true))).code).toBe("not_signed_in");
      expect((await rejection(api.getState())).code).toBe("not_signed_in");
      expect((await rejection(api.remove())).code).toBe("not_signed_in");
      expect(calls).toHaveLength(0);
    }
  });

  it("asks the token provider before every request, so a new token is used", async () => {
    let token = "first";
    const mock = mockFetch(() => json(200, { registered: true, marketing_opt_in: false }));
    const api = new PushApiClient({ storefrontId: "sf-1", accessToken: () => token, deviceId: () => "d", fetch: mock.fetch });
    await api.getState();
    token = "second";
    await api.getState();
    expect(mock.calls.map((c) => c.headers.Authorization)).toEqual(["Bearer first", "Bearer second"]);
  });

  it("reports 401 as an auth error, once, without retrying", async () => {
    const { api, calls } = client(() => json(401, { statusCode: 401, message: "Unauthorized" }));
    const error = await rejection(api.getState());
    expect(error.code).toBe("auth");
    expect(error.status).toBe(401);
    expect(error.message).not.toContain("viewer-token");
    expect(calls).toHaveLength(1);
  });

  it.each(["push_not_configured", "invalid_endpoint", "unknown_push_service", "invalid_subscription_keys", "token_required"])(
    "reads the 400 code %s",
    async (code) => {
      const { api } = client(() => json(400, { code, message: "No." }));
      const error = await rejection(api.register(buildWebPushBody(subscription)));
      expect(error.code).toBe(code);
      expect(error.status).toBe(400);
      expect(error.message).toBe("No.");
    },
  );

  it("reads a validation 400 without a code", async () => {
    const { api } = client(() => json(400, { statusCode: 400, message: ["provider must be one of"], error: "Bad Request" }));
    const error = await rejection(api.register(buildWebPushBody(subscription)));
    expect(error.code).toBe("http");
    expect(error.message).toBe("provider must be one of");
  });

  it("reads 404 no_push_token on consent", async () => {
    const { api } = client(() => json(404, { code: "no_push_token", message: "Register one first." }));
    const error = await rejection(api.setConsent(false));
    expect(error.code).toBe("no_push_token");
    expect(error.status).toBe(404);
  });

  it("reads a body that is not JSON", async () => {
    const { api } = client(() => new Response("Bad gateway", { status: 502 }));
    const error = await rejection(api.getState());
    expect(error).toMatchObject({ code: "http", status: 502 });
  });

  it("reports a network failure", async () => {
    const { api } = client(() => {
      throw new TypeError("Failed to fetch");
    });
    expect((await rejection(api.getConfig())).code).toBe("network");
  });

  it("reports an open with a campaign body or a journey body", async () => {
    const { api, calls } = client(() => new Response(null, { status: 204 }));
    await api.reportOpen({ campaign_id: "c-1" });
    await api.reportOpen({ journey_id: "j-1", journey_step_id: "s-1" });
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ["POST", `${base}/push-opens`, { campaign_id: "c-1" }],
      ["POST", `${base}/push-opens`, { journey_id: "j-1", journey_step_id: "s-1" }],
    ]);
    expect(calls[0].headers).toMatchObject({ Authorization: "Bearer viewer-token", "x-device-id": "device-1", "Content-Type": "application/json" });
  });

  it("sends exactly one shape even when given extra fields", async () => {
    const { api, calls } = client(() => new Response(null, { status: 204 }));
    await api.reportOpen({ campaign_id: "c-1", journey_id: "j-1" } as never);
    expect(calls[0].body).toEqual({ campaign_id: "c-1" });
  });

  it("does not report an open while signed out", async () => {
    const { api, calls } = client(() => new Response(null, { status: 204 }), null);
    expect((await rejection(api.reportOpen({ campaign_id: "c-1" }))).code).toBe("not_signed_in");
    expect(calls).toHaveLength(0);
  });
});
