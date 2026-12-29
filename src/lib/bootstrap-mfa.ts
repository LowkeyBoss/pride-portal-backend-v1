/**
 * Server-side TOTP and short-lived bootstrap-access token primitives.
 *
 * No authenticator secret, TOTP code, password, or access token is logged or
 * returned by this module. The access token is a separate, domain-separated
 * HMAC credential; it is not a portal session and cannot call application APIs.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { authSecret } from "@/lib/env";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_STEP_MS = 30_000;
const ACCESS_TTL_MS = 15 * 60 * 1000;

function decodeBase32(secret: string): Buffer {
  const normalized = secret.trim().toUpperCase().replace(/=+$/, "").replace(/\s/g, "");
  if (!normalized || !/^[A-Z2-7]+$/.test(normalized)) {
    throw new Error("Invalid MFA secret encoding.");
  }
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of normalized) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new Error("Invalid MFA secret encoding.");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
      // Keep only unconsumed bits; this also avoids 32-bit overflow on long
      // authenticator secrets while preserving the decoded bytes exactly.
      value &= (1 << bits) - 1;
    }
  }
  // 128 bits is the minimum accepted enrollment; 512 bits is a generous bound.
  if (bytes.length < 16 || bytes.length > 64) {
    throw new Error("Invalid MFA secret length.");
  }
  return Buffer.from(bytes);
}

function hotp(key: Buffer, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", key).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

/** Generate a standards-compatible six-digit TOTP value for tests/enrollment. */
export function generateTotp(secret: string, atMs: number = Date.now()): string {
  return hotp(decodeBase32(secret), Math.floor(atMs / TOTP_STEP_MS));
}

export type TotpVerification = { valid: boolean; step: number | null };

/** Accept the current step and one adjacent step for clock skew, never more. */
export function verifyTotp(secret: string, code: string, atMs: number = Date.now()): TotpVerification {
  const normalized = code.trim();
  if (!/^\d{6}$/.test(normalized)) return { valid: false, step: null };
  const key = decodeBase32(secret);
  const current = Math.floor(atMs / TOTP_STEP_MS);
  for (const offset of [-1, 0, 1]) {
    const step = current + offset;
    if (step < 0) continue;
    const expected = Buffer.from(hotp(key, step));
    const supplied = Buffer.from(normalized);
    if (expected.length === supplied.length && timingSafeEqual(expected, supplied)) {
      return { valid: true, step };
    }
  }
  return { valid: false, step: null };
}

function accessKey(): Buffer {
  return createHmac("sha256", authSecret()).update("pride-haven-bootstrap-access-v1").digest();
}

function signature(payload: string): string {
  return createHmac("sha256", accessKey()).update(payload).digest("base64url");
}

export type BootstrapAccessToken = { token: string; expiresAt: string };

export function createBootstrapAccessToken(targetFingerprint: string, atMs: number = Date.now()): BootstrapAccessToken {
  const expiresAtMs = atMs + ACCESS_TTL_MS;
  const payload = Buffer.from(JSON.stringify({
    v: 1,
    target: targetFingerprint,
    exp: expiresAtMs,
    nonce: randomBytes(18).toString("base64url"),
  })).toString("base64url");
  return {
    token: `${payload}.${signature(payload)}`,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

/** Verify signature, expiry, version, and target binding without leaking details. */
export function verifyBootstrapAccessToken(
  token: string,
  targetFingerprint: string,
  atMs: number = Date.now(),
): boolean {
  const [payload, suppliedSignature, extra] = token.split(".");
  if (!payload || !suppliedSignature || extra !== undefined) return false;
  const expected = signature(payload);
  const a = Buffer.from(suppliedSignature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      v?: unknown;
      target?: unknown;
      exp?: unknown;
      nonce?: unknown;
    };
    return parsed.v === 1 &&
      parsed.target === targetFingerprint &&
      typeof parsed.exp === "number" && parsed.exp > atMs &&
      typeof parsed.nonce === "string" && parsed.nonce.length >= 16;
  } catch {
    return false;
  }
}

export const BOOTSTRAP_ACCESS_TTL_MS = ACCESS_TTL_MS;
