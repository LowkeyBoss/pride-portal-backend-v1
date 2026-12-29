import { canonicalDate, dayKey, parseInstant, utcDay } from "./dates";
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

/** MongoDB duplicate-key violation (E11000), duck-typed so this module stays driver-free. */
function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === 11000;
}

export function errorResponse(req: Request, err: unknown) {
  // A unique-index violation is a CONFLICT the client can act on (two writers
  // raced past a pre-check), never an opaque 500.
  if (isDuplicateKeyError(err)) {
    err = new ApiError("conflict", "That value is already in use.");
  }
  if (err instanceof ApiError) {
    const headers: Record<string, string> = protectedHeaders(req);
    if (err.code === "rate_limited") {
      const retry = (err.details as { retryAfterSeconds?: number } | undefined)
        ?.retryAfterSeconds;
      if (retry) headers["Retry-After"] = String(retry);
    }
    const details = typeof err.details === "object" && err.details !== null
      ? err.details as Record<string, unknown>
      : undefined;
    return Response.json(
      {
        error: err.message,
        code: err.code,
        ...(err.details ? { details: err.details } : {}),
        ...(err.code === "account_disabled" || err.code === "account_terminated"
          ? { reason: typeof details?.reason === "string" ? details.reason : null, since: typeof details?.since === "string" ? details.since : null }
          : {}),
      },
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

/**
 * An opaque, client-defined JSON object (e.g. per-form privacy settings) that is
 * stored as-is. The shape is the frontend's business; the BACKEND guarantees it
 * is bounded and cannot carry MongoDB operators: plain objects/arrays/scalars
 * only, limited depth, size and key count, no `$`-prefixed or dotted keys.
 */
export function safeJsonObject(
  value: unknown,
  field: string,
  limits: { maxBytes?: number; maxDepth?: number; maxKeys?: number } = {},
): Record<string, unknown> {
  const { maxBytes = 10_000, maxDepth = 4, maxKeys = 100 } = limits;
  const bad = (why: string) => new ApiError("bad_request", `\`${field}\` ${why}`);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw bad("must be an object.");
  }
  const walk = (v: unknown, depth: number): void => {
    if (v === null || typeof v === "boolean" || typeof v === "string") return;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) throw bad("must not contain non-finite numbers.");
      return;
    }
    if (depth >= maxDepth) throw bad(`is nested too deeply (max ${maxDepth} levels).`);
    if (Array.isArray(v)) {
      if (v.length > maxKeys) throw bad(`contains an array longer than ${maxKeys}.`);
      for (const item of v) walk(item, depth + 1);
      return;
    }
    if (typeof v === "object") {
      const keys = Object.keys(v as Record<string, unknown>);
      if (keys.length > maxKeys) throw bad(`has too many keys (max ${maxKeys}).`);
      for (const key of keys) {
        if (!key || key.length > 80 || key.startsWith("$") || key.includes(".") || key.includes("\0")) {
          throw bad("contains an invalid key (no `$` prefix, dots or empty names; max 80 characters).");
        }
        walk((v as Record<string, unknown>)[key], depth + 1);
      }
      return;
    }
    throw bad("contains an unsupported value.");
  };
  walk(value, 0);
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > maxBytes) {
    throw bad(`is too large (max ${maxBytes} bytes).`);
  }
  return value as Record<string, unknown>;
}

export function calendarDay(value: unknown, key: string): string {
  const day = canonicalDate(value);
  if (!day) throw new ApiError("bad_request", `Invalid ${key}. Use a real MM-DD-YYYY date.`);
  return day;
}
export function optionalDay(value: unknown, key: string): string | null {
  return value === null || value === undefined || value === "" ? null : calendarDay(value, key);
}
export function assertBirthday(value: string, joined?: string): string {
  const day = calendarDay(value, "birthday");
  if (dayKey(day) < "1900-01-01" || dayKey(day) > dayKey(joined ?? utcDay(new Date()))) {
    throw new ApiError("bad_request", "Birthday must be between 1900 and the staff join date.");
  }
  return day;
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
  const d = parseInstant(v);
  if (!d) throw new ApiError("bad_request", `\`${key}\` must be a date.`);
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

/**
 * `null` / empty -> no cursor (first page). A cursor that is present but not one
 * this API issued is a client bug and a 400: silently restarting from page 1
 * would make a client that follows `nextCursor` re-read data instead of failing.
 */
export function decodeCursor(raw: string | null): { createdAt: Date; id: string } | null {
  if (!raw) return null;
  const invalid = () => new ApiError("bad_request", "`cursor` is not valid.");
  let iso: string | undefined;
  let id: string | undefined;
  try {
    [iso, id] = Buffer.from(raw, "base64url").toString("utf8").split("|");
  } catch {
    throw invalid();
  }
  const d = new Date(iso ?? "");
  if (Number.isNaN(d.getTime()) || !id) throw invalid();
  return { createdAt: d, id };
}

export function clientIp(req: Request): string | null {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip");
}
