/** Shared API error type. Edge-safe: no Node.js imports. */

export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "password_change_required"
  | "not_found"
  | "conflict"
  | "locked"
  | "rate_limited"
  | "not_implemented"
  | "payload_too_large"
  | "service_unavailable"
  | "internal_error";

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  password_change_required: 403,
  not_found: 404,
  conflict: 409,
  locked: 423,
  rate_limited: 429,
  not_implemented: 501,
  payload_too_large: 413,
  service_unavailable: 503,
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
