import "server-only";
import { randomBytes, createHmac, timingSafeEqual } from "node:crypto";
import { APP_CONFIG } from "@/config/app.config";
import type { AuthTokenClaims, LoginErrorCode } from "@/lib/types";

/* ------------------------------------------------------------------ */
/*  Secrets                                                            */
/* ------------------------------------------------------------------ */
/**
 * In production AUTH_SECRET must be provided (Vercel env var). It is never exposed to
 * the client bundle — this module is server-only.
 */
let ephemeralDevKey: string | undefined;
export function getSecret(): string {
  const secret = process.env.AUTH_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (APP_CONFIG.environment === "production") {
    throw new Error("AUTH_SECRET (min 32 chars) must be set in production.");
  }
  return ephemeralDevKey ??= randomBytes(32).toString("base64url");
}

/* ------------------------------------------------------------------ */
/*  Signed payloads (HMAC-SHA256, compact JSON, base64url)             */
/* ------------------------------------------------------------------ */
export const b64u = (input: Buffer | string): string => Buffer.from(input).toString("base64url");
export const unb64u = (input: string): string => Buffer.from(input, "base64url").toString("utf8");

/** Signs an arbitrary JSON payload. Output format: `<base64url payload>.<base64url sig>`. */
export function signPayload(payload: object): string {
  const body = b64u(JSON.stringify(payload));
  const sig = createHmac("sha256", getSecret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

/** Verifies signature shape/integrity and returns the decoded payload, or null. */
export function verifyPayload<T>(signed: string | null | undefined): T | null {
  if (!signed || !signed.includes(".")) return null;
  const [body, sig] = signed.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", getSecret()).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(unb64u(body)) as T;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/*  Access tokens                                                      */
/* ------------------------------------------------------------------ */
export function signToken(claims: Omit<AuthTokenClaims, "iat" | "exp" | "iss">, ttlMinutes = APP_CONFIG.auth.accessTokenTtlMinutes): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: AuthTokenClaims = { ...claims, iat: now, exp: now + ttlMinutes * 60, iss: APP_CONFIG.auth.issuer };
  return signPayload(payload);
}

export interface TokenCheck {
  ok: boolean;
  claims?: AuthTokenClaims;
  code?: LoginErrorCode;
}

export function verifyToken(token: string | undefined | null): TokenCheck {
  const claims = verifyPayload<AuthTokenClaims>(token);
  if (!claims) return { ok: false, code: "invalid_credentials" };
  if (claims.iss !== APP_CONFIG.auth.issuer) return { ok: false, code: "invalid_credentials" };
  if (!claims.sub || !claims.sid || typeof claims.tv !== "number" || typeof claims.exp !== "number") {
    return { ok: false, code: "invalid_credentials" };
  }
  if (claims.exp * 1000 < Date.now()) return { ok: false, code: "token_expired", claims };
  return { ok: true, claims };
}
