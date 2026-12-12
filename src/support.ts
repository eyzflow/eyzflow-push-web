/** Why push cannot work in this browser. */
export type UnsupportedReason =
  | "no_window"
  | "insecure_context"
  | "no_service_worker"
  | "no_push_manager"
  | "no_notification"
  | "ios_needs_home_screen"
  | "ios_too_old";

export interface SupportInfo {
  supported: boolean;
  reason: UnsupportedReason | null;
  /** True on iPhone and iPad, where only Home Screen web apps on iOS/iPadOS 16.4 or later get push. */
  ios: boolean;
}

export interface SupportEnv {
  window?: unknown;
  navigator?: Partial<Navigator> & { standalone?: boolean };
  isSecureContext?: boolean;
  matchMedia?: (query: string) => { matches: boolean };
}

function defaultEnv(): SupportEnv {
  if (typeof window === "undefined") return {};
  return {
    window,
    navigator: window.navigator as SupportEnv["navigator"],
    isSecureContext: window.isSecureContext,
    matchMedia: typeof window.matchMedia === "function" ? window.matchMedia.bind(window) : undefined,
  };
}

/** The iOS or iPadOS version from a user agent, or null when it is not iOS. iPadOS asks for desktop pages, so it reads as a Mac with touch. */
export function iosVersion(userAgent: string, maxTouchPoints = 0): [number, number] | null {
  const iPhone = /iPhone|iPad|iPod/.test(userAgent);
  const iPadAsMac = !iPhone && /Macintosh/.test(userAgent) && maxTouchPoints > 1;
  if (!iPhone && !iPadAsMac) return null;
  const os = /OS (\d+)[_.](\d+)/.exec(userAgent);
  if (iPhone && os) return [Number(os[1]), Number(os[2])];
  const version = /Version\/(\d+)\.(\d+)/.exec(userAgent);
  if (version) return [Number(version[1]), Number(version[2])];
  return [0, 0];
}

/** Checks whether this browser can take web push, and says why not when it cannot. */
export function detectSupport(env: SupportEnv = defaultEnv()): SupportInfo {
  const nav = env.navigator;
  if (!env.window || !nav) return { supported: false, reason: "no_window", ios: false };
  const ios = iosVersion(nav.userAgent ?? "", nav.maxTouchPoints ?? 0);
  if (ios) {
    const [major, minor] = ios;
    if (major !== 0 && (major < 16 || (major === 16 && minor < 4))) return { supported: false, reason: "ios_too_old", ios: true };
    const standalone = nav.standalone === true || !!env.matchMedia?.("(display-mode: standalone)").matches;
    if (!standalone) return { supported: false, reason: "ios_needs_home_screen", ios: true };
  }
  const reasonFor = (): UnsupportedReason | null => {
    if (env.isSecureContext === false) return "insecure_context";
    if (!("serviceWorker" in nav) || !nav.serviceWorker) return "no_service_worker";
    const w = env.window as Record<string, unknown>;
    if (!("PushManager" in w) || !w.PushManager) return "no_push_manager";
    if (!("Notification" in w) || !w.Notification) return "no_notification";
    return null;
  };
  const reason = reasonFor();
  return { supported: reason === null, reason, ios: !!ios };
}
