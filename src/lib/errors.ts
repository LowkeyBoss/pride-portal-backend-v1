/** Shared API error type. Edge-safe: no Node.js imports. */

export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "invalid_credentials"
  | "account_disabled"
  | "account_terminated"
  | "token_expired"
  | "token_version"
  | "impersonation_read_only"
  | "password_change_required"
  | "not_found"
  | "conflict"
  | "precondition_required"
  | "locked"
  | "rate_limited"
  | "not_implemented"
  | "payload_too_large"
  | "service_unavailable"
  | "bad_gateway"
  | "media_storage_unavailable"
  | "internal_error";

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  invalid_credentials: 401,
  account_disabled: 401,
  account_terminated: 401,
  token_expired: 401,
  token_version: 401,
  impersonation_read_only: 403,
  password_change_required: 403,
  not_found: 404,
  conflict: 409,
  precondition_required: 428,
  locked: 423,
  rate_limited: 429,
  not_implemented: 501,
  payload_too_large: 413,
  service_unavailable: 503,
  bad_gateway: 502,
  media_storage_unavailable: 503,
  internal_error: 500,
};

export class ApiError extends Error {
  code: ErrorCode;
  status: number;
  details?: unknown;
  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.status = STATUS[code];
    this.details = details;
  }
}
