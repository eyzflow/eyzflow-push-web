/** Messages the service worker posts to the pages it controls. Shared by the page library and the worker. */
export const OPEN_MESSAGE = "eyzflow-push:open";
export const SUBSCRIPTION_CHANGE_MESSAGE = "eyzflow-push:subscription-change";
/** A page posts this to the worker once it listens, so a click that opened it reaches its onOpen. */
export const READY_MESSAGE = "eyzflow-push:ready";

/** What a notification carries in its data, as the backend sends it (all values are strings). */
export interface PushData {
  /** Set on campaign pushes. */
  campaign_id?: string;
  /** Set on journey pushes, with journey_step_id. */
  journey_id?: string;
  journey_step_id?: string;
  link?: string;
  [key: string]: unknown;
}

/** A tap or click on a notification, as `onOpen` receives it. */
export interface PushOpenEvent {
  /** The campaign that sent the push; null for a journey push. */
  campaignId: string | null;
  /** The journey that sent the push; null for a campaign push. */
  journeyId: string | null;
  /** The journey step that sent the push; null for a campaign push. */
  journeyStepId: string | null;
  /** The link the notification carries; null when it has none. */
  link: string | null;
  /** The raw data of the notification. */
  data: PushData;
}

export interface OpenMessage extends PushOpenEvent {
  type: typeof OPEN_MESSAGE;
}

export function isOpenMessage(value: unknown): value is OpenMessage {
  return typeof value === "object" && value !== null && (value as { type?: unknown }).type === OPEN_MESSAGE;
}

export function isSubscriptionChangeMessage(value: unknown): boolean {
  return typeof value === "object" && value !== null && (value as { type?: unknown }).type === SUBSCRIPTION_CHANGE_MESSAGE;
}

export function isReadyMessage(value: unknown): boolean {
  return typeof value === "object" && value !== null && (value as { type?: unknown }).type === READY_MESSAGE;
}

/** Which campaign or journey step a push came from: the body of POST push-opens. Exactly one shape. */
export type PushRef = { campaign_id: string } | { journey_id: string; journey_step_id: string };

/** Query parameters the service worker adds to the page a click opens, so the page can report the open. */
export const OPEN_QUERY_PARAMS = {
  campaign: "eyz_push_campaign",
  journey: "eyz_push_journey",
  step: "eyz_push_step",
} as const;

function idOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * The campaign or journey step in a push's data, or null when it carries neither (a journey id without its step is
 * not enough). A campaign id wins if both are there; the backend never sends both.
 */
export function pushRefFrom(data: { campaign_id?: unknown; journey_id?: unknown; journey_step_id?: unknown } | null | undefined): PushRef | null {
  if (!data || typeof data !== "object") return null;
  const campaign = idOf(data.campaign_id);
  if (campaign) return { campaign_id: campaign };
  const journey = idOf(data.journey_id);
  const step = idOf(data.journey_step_id);
  return journey && step ? { journey_id: journey, journey_step_id: step } : null;
}

/** One string per campaign or journey step, to tell repeats apart. */
export function pushRefKey(ref: PushRef): string {
  return "campaign_id" in ref ? `campaign:${ref.campaign_id}` : `journey:${ref.journey_id}:${ref.journey_step_id}`;
}

/** The URL with the push's ids added as query parameters. Keeps the rest of the query and the hash. */
export function withOpenParams(url: string, ref: PushRef): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const params = parsed.searchParams;
  params.delete(OPEN_QUERY_PARAMS.campaign);
  params.delete(OPEN_QUERY_PARAMS.journey);
  params.delete(OPEN_QUERY_PARAMS.step);
  if ("campaign_id" in ref) params.set(OPEN_QUERY_PARAMS.campaign, ref.campaign_id);
  else {
    params.set(OPEN_QUERY_PARAMS.journey, ref.journey_id);
    params.set(OPEN_QUERY_PARAMS.step, ref.journey_step_id);
  }
  return parsed.href;
}

/**
 * Reads the push's ids from a URL the worker opened. `found` says whether any of the parameters was there; `url` is
 * the URL without them, the rest of the query and the hash kept.
 */
export function readOpenParams(url: string): { ref: PushRef | null; found: boolean; url: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ref: null, found: false, url };
  }
  const params = parsed.searchParams;
  const names = Object.values(OPEN_QUERY_PARAMS);
  const found = names.some((name) => params.has(name));
  if (!found) return { ref: null, found: false, url };
  const ref = pushRefFrom({
    campaign_id: params.get(OPEN_QUERY_PARAMS.campaign),
    journey_id: params.get(OPEN_QUERY_PARAMS.journey),
    journey_step_id: params.get(OPEN_QUERY_PARAMS.step),
  });
  for (const name of names) params.delete(name);
  return { ref, found: true, url: parsed.href };
}
