/**
 * Why a call failed. Backend codes (`push_not_configured`, `no_push_token`, `invalid_endpoint`, ...) are passed
 * through as they come; the library adds its own for what happens in the browser.
 */
export type EYZFlowPushErrorCode =
  | "not_initialized"
  | "unsupported"
  | "not_signed_in"
  | "auth"
  | "permission_denied"
  | "permission_dismissed"
  | "push_not_configured"
  | "no_push_token"
  | "invalid_endpoint"
  | "unknown_push_service"
  | "invalid_subscription_keys"
  | "token_required"
  | "subscribe_failed"
  | "service_worker_failed"
  | "network"
  | "http"
  | (string & {});

export class EYZFlowPushError extends Error {
  readonly code: EYZFlowPushErrorCode;
  /** The HTTP status, when the error came from the API. */
  readonly status: number | null;

  constructor(code: EYZFlowPushErrorCode, message: string, status: number | null = null) {
    super(message);
    this.name = "EYZFlowPushError";
    this.code = code;
    this.status = status;
  }
}

export function isEYZFlowPushError(value: unknown): value is EYZFlowPushError {
  return value instanceof EYZFlowPushError;
}
