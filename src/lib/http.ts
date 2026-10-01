import { randomUUID, randomBytes } from "crypto";
import { ApiError, type ErrorCode } from "@/lib/errors";
import { corsHeaders, publicCorsHeaders, PREFLIGHT_VARY } from "@/lib/cors";

export { ApiError, type ErrorCode };
export { corsHeaders, publicCorsHeaders, isAllowedOrigin, allowedOrigins } from "@/lib/cors";

export function newId(prefix = "id"): string {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

export function newRequestId(): string {
  return randomUUID();
}

export const DEFAULT_BODY_LIMIT = 16 * 1024;
export const DOCUMENT_BODY_LIMIT = 256 * 1024;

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

export function errorResponse(req: Request, err: unknown) {
  if (err instanceof ApiError) {
    const headers: Record<string, string> = protectedHeaders(req);
    if (err.code === "rate_limited") {
      const retry = (err.details as { retryAfterSeconds?: number } | undefined)
        ?.retryAfterSeconds;
      if (retry) headers["Retry-After"] = String(retry);
    }
    return Response.json(
      { error: err.message, code: err.code, ...(err.details ? { details: err.details } : {}) },
      { status: err.status, headers },
    );
  }
  const requestId = newRequestId();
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError("bad_request", "Request body must be valid JSON.");
  }
  // Every handler reads fields off the body, so it must be a JSON object.
  // `null`, arrays and scalars are valid JSON but would crash property access.
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ApiError("bad_request", "Request body must be a JSON object.");
  }
  return parsed as T;
}

/**
 * Preflight response. Allowed origin -> 204 with the credentialed CORS
 * headers. Anything else (unlisted, `null`, or no Origin at all) -> 403 with a
 * JSON error and NO CORS headers, so the browser blocks the real request.
 */
function preflightResponse(headers: Record<string, string>) {
  if (Object.keys(headers).length) {
    return new Response(null, { status: 204, headers: { ...headers, Vary: PREFLIGHT_VARY } });
  }
  return Response.json(
    { error: "Origin is not allowed.", code: "forbidden" },
    { status: 403, headers: { Vary: PREFLIGHT_VARY, "Cache-Control": "no-store" } },
  );
}

export function preflight(req: Request) {
  return preflightResponse(corsHeaders(req));
}

export function publicPreflight(req: Request) {
  return preflightResponse(publicCorsHeaders(req));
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

/**
 * Optional text that may be CLEARED: absent -> undefined (leave unchanged),
 * `null` or "" -> null (clear it), otherwise a trimmed, length-checked string.
 * `str()` cannot express this because it maps "" to undefined.
 */
export function nullableStr(
  body: Record<string, unknown>,
  key: string,
  max: number,
): string | null | undefined {
  const raw = body[key];
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "string") {
    throw new ApiError("bad_request", `\`${key}\` must be a string or null.`);
  }
  const value = raw.trim();
  if (value.length > max) throw new ApiError("bad_request", `\`${key}\` is too long.`);
  return value === "" ? null : value;
}

/** Validate a MM-DD birthday as a real calendar day (Feb 29 allowed). */
export function assertBirthday(value: string, key = "birthday"): string {
  const match = /^(\d{2})-(\d{2})$/.exec(value);
  const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (match) {
    const month = Number(match[1]);
    const day = Number(match[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth[month - 1]) return value;
  }
  throw new ApiError("bad_request", `\`${key}\` must be a valid MM-DD date.`);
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

/**
 * Coerce a plain JSON value into a record of string answers. Rejects nested
 * objects/arrays so user input can never smuggle MongoDB operators into
 * stored documents that are later used in queries.
 */
export function stringMap(body: Record<string, unknown>, key: string): Record<string, string> {
  const raw = body[key] ?? {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ApiError("bad_request", `\`${key}\` must be an object.`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === undefined || v === null) continue;
    if (typeof v === "object") throw new ApiError("bad_request", `\`${key}.${k}\` must be a string.`);
    out[k] = String(v);
  }
  return out;
}

/** Escape arbitrary user input for use inside a MongoDB $regex. */
export function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
