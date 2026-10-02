/**
 * Centralized CORS policy. Edge-safe: pure string logic, no Node.js imports.
 *
 * Used by API route handlers (via http.ts) and by src/proxy.ts, which applies
 * it to EVERY /api/* response — including framework-generated 404/405
 * responses that never reach a route handler, so a browser always sees the
 * real HTTP status instead of an opaque "no Access-Control-Allow-Origin" CORS
 * failure.
 *
 * Policy (credentialed endpoints):
 *   - The request Origin must be listed in CORS_ORIGINS (exact origin match).
 *   - Allowed -> `Access-Control-Allow-Origin: <that exact origin>` and
 *     `Access-Control-Allow-Credentials: true`. Never `*` with credentials.
 *   - Not allowed (or missing / `null`) -> no CORS headers at all (fail closed).
 */
import { corsInvalidEntryCount, corsOrigins, corsPublicOpen } from "@/lib/env";

export const CORS_METHODS = "GET,POST,PATCH,PUT,DELETE,OPTIONS";
/** Baseline request headers. Preflights may negotiate benign extras on top. */
export const CORS_HEADERS = "Content-Type, Accept, X-Requested-With, X-CSRF-Token, If-Match, Authorization";
/** Response headers cross-origin JavaScript is allowed to read. */
export const CORS_EXPOSE_HEADERS = "X-Request-Id, Retry-After";
export const CORS_MAX_AGE = "600";
/** `Vary` for preflight responses: they differ per origin and requested headers. */
export const PREFLIGHT_VARY =
  "Origin, Access-Control-Request-Method, Access-Control-Request-Headers";

export function allowedOrigins(): string[] {
  // "null" is filtered defensively: if it were ever listed (misconfiguration),
  // sandboxed iframes and redirect-tainted contexts from ANY site would gain
  // credentialed access. The "null" origin must never be trusted.
  return corsOrigins().filter((o) => o !== "*" && o !== "null");
}

export function isAllowedOrigin(origin: string | null): boolean {
  // `Origin: null` (sandboxed iframe, redirect, file://) carries no trustworthy
  // provenance — fail closed regardless of configuration.
  if (!origin) return false;
  const normalized = origin.trim().toLowerCase();
  if (!normalized || normalized === "null") return false;
  return allowedOrigins().includes(normalized);
}

export function isPublicOpen(): boolean {
  return corsPublicOpen();
}

/** Paths served with PUBLIC (credential-less) CORS semantics. */
export function isPublicPath(pathname: string): boolean {
  return pathname === "/api/health" || pathname.startsWith("/api/public/");
}

const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;

/**
 * `Access-Control-Allow-Headers` for an allowed origin: the baseline list plus
 * any additional header names the browser announced in
 * `Access-Control-Request-Headers`. The origin is already trusted for
 * credentialed access, so tolerating extra request headers (e.g. a tracing id
 * the frontend adds later) is safe; names are validated as HTTP tokens so
 * nothing can be injected into the response.
 */
function allowHeadersFor(req: Request): string {
  const requested = req.headers.get("access-control-request-headers");
  if (!requested) return CORS_HEADERS;
  const base = CORS_HEADERS.split(",").map((h) => h.trim());
  const seen = new Set(base.map((h) => h.toLowerCase()));
  const extra: string[] = [];
  for (const raw of requested.split(",").slice(0, 40)) {
    const name = raw.trim();
    if (name === "*" || !HEADER_TOKEN.test(name)) continue;
    const lower = name.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    extra.push(name);
  }
  return [...base, ...extra].join(", ");
}

/**
 * Credentialed CORS headers for authenticated endpoints. Returns {} when the
 * origin is not explicitly allowed (fail closed — never `*` with credentials).
 */
export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  if (!origin || !isAllowedOrigin(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin.trim().toLowerCase(),
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": CORS_METHODS,
    "Access-Control-Allow-Headers": allowHeadersFor(req),
    "Access-Control-Expose-Headers": CORS_EXPOSE_HEADERS,
    "Access-Control-Max-Age": CORS_MAX_AGE,
  };
}

/**
 * CORS headers for unauthenticated PUBLIC endpoints. Falls back to reflecting
 * any origin WITHOUT credentials when explicitly enabled via CORS_PUBLIC_OPEN
 * (or CORS_ORIGINS containing "*"). Authenticated endpoints must never use this.
 */
export function publicCorsHeaders(req: Request): Record<string, string> {
  const credentialed = corsHeaders(req);
  if (Object.keys(credentialed).length) return credentialed;
  const origin = req.headers.get("origin");
  // Never reflect "null" even in public-open mode: Access-Control-Allow-Origin:
  // null is a flagged misconfiguration that lets any sandboxed context read the
  // response. Everything else is unchanged.
  if (origin && origin.trim().toLowerCase() !== "null" && isPublicOpen()) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Expose-Headers": CORS_EXPOSE_HEADERS,
      "Access-Control-Max-Age": CORS_MAX_AGE,
    };
  }
  return {};
}

/** CORS headers for whichever policy applies to this request path. */
export function corsHeadersForPath(req: Request): Record<string, string> {
  let pathname = "";
  try {
    pathname = new URL(req.url).pathname;
  } catch {
    /* unparseable URL: treat as credentialed (strictest) */
  }
  return isPublicPath(pathname) ? publicCorsHeaders(req) : corsHeaders(req);
}

/**
 * Non-secret CORS configuration summary for the public health endpoint.
 * `origin` (when provided) is checked against the allow-list so an operator
 * can confirm — from a plain GET, no browser needed — that a given frontend
 * origin is recognised by the DEPLOYED configuration.
 *
 * Counts and a yes/no answer only: the allow-list itself is deliberately NOT
 * published by an unauthenticated endpoint (it tells an attacker which sibling
 * origins are trusted). `originAllowed` for a specific origin reveals nothing a
 * preflight does not already reveal.
 */
export function corsDiagnostics(origin?: string | null) {
  return {
    credentials: true,
    configuredOrigins: allowedOrigins().length,
    invalidEntries: corsInvalidEntryCount(),
    publicOpen: isPublicOpen(),
    ...(origin !== undefined
      ? { checkedOrigin: origin, originAllowed: isAllowedOrigin(origin) }
      : {}),
  };
}
