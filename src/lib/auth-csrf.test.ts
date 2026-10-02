import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertMutationAllowed } from "@/lib/auth";
import { ApiError } from "@/lib/errors";

const saved = new Map<string, string | undefined>();
const envKeys = ["CORS_ORIGINS", "NODE_ENV"] as const;

function setTestEnv() {
  const env = process.env as Record<string, string | undefined>;
  for (const key of envKeys) {
    if (!saved.has(key)) saved.set(key, env[key]);
  }
  env.CORS_ORIGINS = "https://frontend.example.test";
  env.NODE_ENV = "production";
}

function mutation(headers: Record<string, string>) {
  return new Request("https://api.example.test/api/settings", {
    method: "PUT",
    headers: {
      origin: "https://frontend.example.test",
      cookie: "ph_session=session-value; ph_csrf=csrf-cookie-value",
      ...headers,
    },
  });
}

beforeEach(setTestEnv);

afterEach(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
});

describe("cookie-authenticated cross-site mutation CSRF", () => {
  it("accepts the frontend's preflighted X-Requested-With fallback when the host-only CSRF cookie is unreadable", () => {
    expect(() => assertMutationAllowed(mutation({ "x-requested-with": "XMLHttpRequest" }), null)).not.toThrow();
  });

  it("rejects a missing fallback header and never falls back for a supplied bad token", () => {
    expect(() => assertMutationAllowed(mutation({}), null)).toThrow(ApiError);
    expect(() => assertMutationAllowed(mutation({
      "x-requested-with": "XMLHttpRequest",
      "x-csrf-token": "wrong-token",
    }), null)).toThrow(ApiError);
  });

  it("rejects the fallback header when the request Origin is not allowlisted", () => {
    const req = new Request("https://api.example.test/api/settings", {
      method: "PUT",
      headers: {
        origin: "https://evil.example.test",
        cookie: "ph_session=session-value; ph_csrf=csrf-cookie-value",
        "x-requested-with": "XMLHttpRequest",
      },
    });
    expect(() => assertMutationAllowed(req, null)).toThrow(ApiError);
  });
});
