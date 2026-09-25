import { randomUUID, randomBytes } from "crypto";

export function newId(prefix = "id"): string {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

export const DEFAULT_BODY_LIMIT = 16 * 1024;
export const DOCUMENT_BODY_LIMIT = 256 * 1024;

export function allowedOrigins(): string[] {
  const raw = [
    process.env.FRONTEND_ORIGIN,
    process.env.FRONTEND_ORIGIN_STAGING,
    process.env.FRONTEND_ORIGIN_DEV,
    process.env.NODE_ENV !== "production" ? "http://localhost:3000" : undefined,
  ].filter(Boolean) as string[];
  return [...new Set(raw.flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean))];
}

export function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return false;
  return allowedOrigins().includes(origin);
}

export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  if (!origin || !isAllowedOrigin(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": "GET,POST,PATCH,PUT,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-CSRF-Token, X-Requested-With",
    "Access-Control-Max-Age": "600",
  };
}

export function protectedHeaders(req: Request): Record<string, string> {
  return {
    ...corsHeaders(req),
    "Cache-Control": "private, no-store",
    Vary: "Cookie, Origin",
  };
}

export function json(req: Request, data: unknown, status = 200, extra: HeadersInit = {}) {
  return Response.json(data, {
    status,
    headers: { ...protectedHeaders(req), ...(extra as Record<string, string>) },
  });
}

export type ErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "locked"
  | "rate_limited"
  | "not_implemented"
  | "payload_too_large"
  | "internal_error";

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  locked: 423,
  rate_limited: 429,
  not_implemented: 501,
  payload_too_large: 413,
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

export function errorResponse(req: Request, err: unknown) {
  if (err instanceof ApiError) {
    return Response.json(
      { error: err.message, code: err.code, ...(err.details ? { details: err.details } : {}) },
      { status: err.status, headers: protectedHeaders(req) },
    );
  }
  const requestId = randomUUID();
  const url = (() => {
    try {
      return new URL(req.url).pathname;
    } catch {
      return "unknown";
    }
  })();
  console.error(
    JSON.stringify({
      level: "error",
      requestId,
      route: url,
      method: req.method,
      timestamp: new Date().toISOString(),
      category: "unhandled_exception",
      message: err instanceof Error ? err.message : String(err),
    }),
  );
  return Response.json(
    { error: "An unexpected error occurred.", code: "internal_error", requestId },
    { status: 500, headers: protectedHeaders(req) },
  );
}

export async function readJson<T = Record<string, unknown>>(
  req: Request,
  limit = DEFAULT_BODY_LIMIT,
): Promise<T> {
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > limit) {
    throw new ApiError("payload_too_large", "Request body is too large.");
  }
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError("bad_request", "Request body must be valid JSON.");
  }
}

export function preflight(req: Request) {
  const headers = corsHeaders(req);
  return new Response(null, { status: Object.keys(headers).length ? 204 : 403, headers });
}

/* ------------------------- validation helpers ------------------------ */

export function str(
  body: Record<string, unknown>,
  key: string,
  opts: { required?: boolean; max?: number; min?: number } = {},
): string | undefined {
  const raw = body[key];
  if (raw === undefined || raw === null || raw === "") {
    if (opts.required) throw new ApiError("bad_request", `\`${key}\` is required.`);
    return undefined;
  }
  if (typeof raw !== "string") throw new ApiError("bad_request", `\`${key}\` must be a string.`);
  const value = raw.trim();
  if (opts.min && value.length < opts.min)
    throw new ApiError("bad_request", `\`${key}\` is too short.`);
  if (opts.max && value.length > opts.max)
    throw new ApiError("bad_request", `\`${key}\` is too long.`);
  return value;
}

export function enumValue<T extends string>(
  body: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
  required = false,
): T | undefined {
  const v = str(body, key, { required });
  if (v === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(v))
    throw new ApiError("bad_request", `\`${key}\` must be one of: ${allowed.join(", ")}.`);
  return v as T;
}

export function boolValue(body: Record<string, unknown>, key: string): boolean | undefined {
  const v = body[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw new ApiError("bad_request", `\`${key}\` must be a boolean.`);
  return v;
}

export function intValue(body: Record<string, unknown>, key: string): number | undefined {
  const v = body[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v))
    throw new ApiError("bad_request", `\`${key}\` must be a number.`);
  return Math.trunc(v);
}

export function dateValue(body: Record<string, unknown>, key: string): Date | undefined {
  const v = body[key];
  if (v === undefined || v === null || v === "") return undefined;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) throw new ApiError("bad_request", `\`${key}\` must be a date.`);
  return d;
}

/* ----------------------------- pagination ---------------------------- */

export function clampLimit(raw: string | null, def = 50): number {
  const n = raw ? Number(raw) : def;
  if (!Number.isFinite(n)) return def;
  return Math.min(100, Math.max(1, Math.trunc(n)));
}

export function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`).toString("base64url");
}

export function decodeCursor(raw: string | null): { createdAt: Date; id: string } | null {
  if (!raw) return null;
  try {
    const [iso, id] = Buffer.from(raw, "base64url").toString("utf8").split("|");
    const d = new Date(iso);
    if (Number.isNaN(d.getTime()) || !id) return null;
    return { createdAt: d, id };
  } catch {
    return null;
  }
}

export function clientIp(req: Request): string | null {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip");
}
