/** Messages the service worker posts to the pages it controls. Shared by the page library and the worker. */
export const OPEN_MESSAGE = "eyzflow-push:open";
export const SUBSCRIPTION_CHANGE_MESSAGE = "eyzflow-push:subscription-change";
/** A page posts this to the worker once it listens, so a click that opened it reaches its onOpen. */
export const READY_MESSAGE = "eyzflow-push:ready";

/** What a notification carries in its data, as the backend sends it (all values are strings). */
export interface PushData {
  campaign_id?: string;
  link?: string;
  [key: string]: unknown;
}

/** A tap or click on a notification, as `onOpen` receives it. */
export interface PushOpenEvent {
  campaignId: string | null;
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
