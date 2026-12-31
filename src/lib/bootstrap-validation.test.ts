import { describe, expect, it } from "vitest";
import {
  readOptionalOriginalPlanDigest,
  readOptionalPasswordPair,
  readOptionalPlanDigest,
  validateMfaCode,
  validateNewOwnerCredentials,
} from "@/lib/bootstrap-validation";

const body = {
  username: "Owner.Example",
  displayName: "  Example Owner  ",
  email: "OWNER@EXAMPLE.TEST",
  password: "  a-secure-test-password-123  ",
  confirmPassword: "  a-secure-test-password-123  ",
};

describe("Owner credential validation", () => {
  it("normalizes identity fields but preserves opaque password whitespace", () => {
    const result = validateNewOwnerCredentials(body);
    expect(result.identity).toEqual({
      username: "owner.example",
      displayName: "Example Owner",
      email: "owner@example.test",
    });
    expect(result.password).toBe(body.password);
  });

  it("requires a strong new password and an exact confirmation", () => {
    expect(() => validateNewOwnerCredentials({ ...body, password: "short", confirmPassword: "short" })).toThrow(/24 characters/);
    expect(() => validateNewOwnerCredentials({ ...body, confirmPassword: "different" })).toThrow(/confirmation/);
    expect(() => readOptionalPasswordPair({ password: body.password })).toThrow(/together/);
  });

  it("validates MFA and plan identifiers without accepting objects", () => {
    expect(validateMfaCode({ mfaCode: " 123456 " })).toBe("123456");
    expect(() => validateMfaCode({ mfaCode: 123456 })).toThrow();
    expect(readOptionalPlanDigest({ planDigest: "a".repeat(64) })).toBe("a".repeat(64));
    expect(readOptionalOriginalPlanDigest({ originalPlanDigest: "B".repeat(64) })).toBe("b".repeat(64));
    expect(() => readOptionalPlanDigest({ planDigest: "not-a-digest" })).toThrow();
    expect(() => readOptionalOriginalPlanDigest({ originalPlanDigest: "not-a-digest" })).toThrow();
  });
});
