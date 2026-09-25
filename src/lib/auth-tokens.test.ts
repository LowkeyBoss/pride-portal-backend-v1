import { afterEach, describe, expect, it } from "vitest";

const ENV = process.env as Record<string, string | undefined>;
const savedSecret = ENV.AUTH_SECRET;
const savedNodeEnv = ENV.NODE_ENV;

ENV.AUTH_SECRET = "test-secret-that-is-long-enough";
ENV.NODE_ENV = "production";

afterEach(() => {
  ENV.AUTH_SECRET = "test-secret-that-is-long-enough";
  ENV.NODE_ENV = "production";
});

// Import after env is set (authSecret() reads lazily, but be explicit).
import {
  createSessionToken,
  hashPassword,
  parseSessionToken,
  signToken,
  verifyPassword,
  verifyToken,
} from "@/lib/auth";

describe("token signing", () => {
  it("round-trips payloads", () => {
    const token = signToken("hello-session");
    expect(verifyToken(token)).toBe("hello-session");
  });

  it("rejects tampered and malformed tokens", () => {
    const token = signToken("hello-session");
    const [body, sig] = token.split(".");
    expect(verifyToken(`${body}X.${sig}`)).toBeNull();
    expect(verifyToken(`${body}.${sig}X`)).toBeNull();
    expect(verifyToken("not-a-token")).toBeNull();
    expect(verifyToken("")).toBeNull();
  });

  it("rejects tokens signed with a different secret", () => {
    const token = signToken("hello-session");
    ENV.AUTH_SECRET = "a-different-long-test-secret";
    expect(verifyToken(token)).toBeNull();
  });
});

describe("session tokens", () => {
  it("round-trips session id + token version", () => {
    const token = createSessionToken("sess_abc", 3);
    const parsed = parseSessionToken(token);
    expect(parsed?.sid).toBe("sess_abc");
    expect(parsed?.tv).toBe(3);
    expect(parsed!.exp).toBeGreaterThan(Date.now());
  });

  it("rejects expired tokens", () => {
    const expired = signToken(JSON.stringify({ sid: "sess_x", tv: 1, exp: Date.now() - 1000 }));
    expect(parseSessionToken(expired)).toBeNull();
  });
});

describe("password hashing", () => {
  it("verifies correct passwords and rejects wrong ones", async () => {
    const hash = await hashPassword("a-very-long-test-password");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("a-very-long-test-password", hash)).toBe(true);
    expect(await verifyPassword("wrong-password", hash)).toBe(false);
    expect(await verifyPassword("anything", "garbage")).toBe(false);
  });

  it("produces unique salts", async () => {
    const a = await hashPassword("same-password-here!!");
    const b = await hashPassword("same-password-here!!");
    expect(a).not.toBe(b);
  });
});

// Restore (vitest runs files in isolation, but keep it tidy).
if (savedSecret === undefined) delete ENV.AUTH_SECRET;
else ENV.AUTH_SECRET = savedSecret;
if (savedNodeEnv === undefined) delete ENV.NODE_ENV;
else ENV.NODE_ENV = savedNodeEnv;
