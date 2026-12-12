import { describe, expect, it } from "vitest";
import { detectSupport, iosVersion } from "../src/support";

const chrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const iphone = (v: string) => `Mozilla/5.0 (iPhone; CPU iPhone OS ${v} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1`;
const ipad = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Safari/605.1.15";

function env(userAgent: string, extra: Record<string, unknown> = {}, win: Record<string, unknown> = { PushManager: {}, Notification: {} }) {
  return {
    window: win,
    navigator: { userAgent, serviceWorker: {} as ServiceWorkerContainer, maxTouchPoints: 0, ...extra },
    isSecureContext: true,
    matchMedia: () => ({ matches: false }),
  };
}

describe("detectSupport", () => {
  it("supports a desktop browser with service workers and PushManager", () => {
    expect(detectSupport(env(chrome))).toEqual({ supported: true, reason: null, ios: false });
  });

  it("reports what is missing", () => {
    expect(detectSupport({}).reason).toBe("no_window");
    expect(detectSupport({ ...env(chrome), isSecureContext: false }).reason).toBe("insecure_context");
    expect(detectSupport({ ...env(chrome), navigator: { userAgent: chrome } }).reason).toBe("no_service_worker");
    expect(detectSupport(env(chrome, {}, { Notification: {} })).reason).toBe("no_push_manager");
    expect(detectSupport(env(chrome, {}, { PushManager: {} })).reason).toBe("no_notification");
  });

  it("needs a Home Screen web app on iOS 16.4 and later", () => {
    expect(detectSupport(env(iphone("17_2"))).reason).toBe("ios_needs_home_screen");
    expect(detectSupport(env(iphone("17_2"), { standalone: true }))).toEqual({ supported: true, reason: null, ios: true });
    expect(detectSupport({ ...env(iphone("16_4")), matchMedia: () => ({ matches: true }) }).supported).toBe(true);
  });

  it("says iOS before 16.4 is too old", () => {
    expect(detectSupport(env(iphone("16_3"), { standalone: true })).reason).toBe("ios_too_old");
    expect(detectSupport(env(iphone("15_8"), { standalone: true })).reason).toBe("ios_too_old");
  });

  it("knows an iPad that reads as a Mac by its touch points", () => {
    expect(iosVersion(ipad, 0)).toBeNull();
    expect(iosVersion(ipad, 5)).toEqual([16, 3]);
    expect(detectSupport(env(ipad, { maxTouchPoints: 5, standalone: true })).reason).toBe("ios_too_old");
  });
});
