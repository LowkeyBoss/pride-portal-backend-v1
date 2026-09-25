/**
 * Centralized CORS policy. Edge-safe: pure string logic, no Node.js imports.
 * Used by both API routes (via http.ts) and src/middleware.ts.
 */
import { corsOrigins, corsPublicOpen } from "@/lib/env";

export const CORS_METHODS = "GET,POST,PATCH,PUT,DELETE,OPTIONS";
export const CORS_HEADERS = "Content-Type, X-CSRF-Token, X-Requested-With, Authorization";
export const CORS_MAX_AGE = "600";

export function allowedOrigins(): string[] {
  // "null" is filtered defensively: if it were ever listed (misconfiguration),
  // sandboxed iframes and redirect-tainted contexts from ANY site would gain
  // credentialed access. The "null" origin must never be trusted.
  return corsOrigins().filter((o) => o !== "*" && o !== "null");
}

export function isAllowedOrigin(origin: string | null): boolean {
  // `Origin: null` (sandboxed iframe, redirect, file://) carries no trustworthy
  // provenance — fail closed regardless of configuration.
  if (!origin || origin === "null") return false;
  return allowedOrigins().includes(origin);
}

export function isPublicOpen(): boolean {
  return corsPublicOpen();
}

/**
 * Credentialed CORS headers for authenticated endpoints. Returns {} when the
 * origin is not explicitly allowed (fail closed — never `*` with credentials).
 */
export function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  if (!origin || !isAllowedOrigin(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": CORS_METHODS,
    "Access-Control-Allow-Headers": CORS_HEADERS,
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
  if (origin && origin !== "null" && isPublicOpen()) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": CORS_MAX_AGE,
    };
  }
  return {};
}
