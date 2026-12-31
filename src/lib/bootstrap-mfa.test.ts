import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createBootstrapAccessToken,
  generateTotp,
  verifyBootstrapAccessToken,
  verifyTotp,
} from "@/lib/bootstrap-mfa";

// RFC 6238's public test key; this is test data, never a production secret.
const TEST_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const savedAuth = process.env.AUTH_SECRET;

beforeEach(() => {
  process.env.AUTH_SECRET = "bootstrap-unit-test-secret-long-enough";
});

afterEach(() => {
  if (savedAuth === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = savedAuth;
});

describe("bootstrap TOTP", () => {
  it("matches the RFC SHA-1 test vector at 59 seconds (six digits)", () => {
    expect(generateTotp(TEST_SECRET, 59_000)).toBe("287082");
    expect(verifyTotp(TEST_SECRET, "287082", 59_000)).toEqual({ valid: true, step: 1 });
  });

  it("accepts one adjacent step for clock skew but rejects a stale code", () => {
    const code = generateTotp(TEST_SECRET, 59_000);
    expect(verifyTotp(TEST_SECRET, code, 89_000).valid).toBe(true);
    expect(verifyTotp(TEST_SECRET, code, 119_000)).toEqual({ valid: false, step: null });
    expect(verifyTotp(TEST_SECRET, "000000", 59_000).valid).toBe(false);
    expect(verifyTotp(TEST_SECRET, "12", 59_000).valid).toBe(false);
  });

  it("rejects malformed secrets without including the supplied value", () => {
    expect(() => generateTotp("not-a-valid-secret")).toThrow(/MFA secret/);
  });
});

describe("bootstrap access tokens", () => {
  it("is target-bound, expiring, and tamper-evident", () => {
    const at = 1_700_000_000_000;
    const { token } = createBootstrapAccessToken("target-a", at);
    expect(verifyBootstrapAccessToken(token, "target-a", at)).toBe(true);
    expect(verifyBootstrapAccessToken(token, "target-b", at)).toBe(false);
    expect(verifyBootstrapAccessToken(token, "target-a", at + 15 * 60 * 1000)).toBe(false);
    expect(verifyBootstrapAccessToken(`${token}x`, "target-a", at)).toBe(false);
  });
});
