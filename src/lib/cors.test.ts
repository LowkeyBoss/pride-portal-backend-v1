import { afterEach, describe, expect, it } from "vitest";
import { corsHeaders, isAllowedOrigin, publicCorsHeaders } from "@/lib/cors";

const ENV_KEYS = ["CORS_ORIGINS", "CORS_PUBLIC_OPEN", "FRONTEND_ORIGIN", "NODE_ENV"] as const;
const saved = new Map<string, string | undefined>();

function setEnv(vars: Record<string, string | undefined>) {
  for (const k of ENV_KEYS) {
    if (!saved.has(k)) saved.set(k, process.env[k]);
  }
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

afterEach(() => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  saved.clear();
});

function reqWithOrigin(origin: string | null): Request {
  return new Request("https://api.example.test/api/staff", {
    headers: origin ? { origin } : {},
  });
}

describe("credentialed CORS", () => {
  it("allows explicitly listed origins with credentials", () => {
    setEnv({ CORS_ORIGINS: "https://www.pridehaven.xyz, https://pridehaven.xyz", NODE_ENV: "production" });
    expect(isAllowedOrigin("https://www.pridehaven.xyz")).toBe(true);
    const headers = corsHeaders(reqWithOrigin("https://www.pridehaven.xyz"));
    expect(headers["Access-Control-Allow-Origin"]).toBe("https://www.pridehaven.xyz");
    expect(headers["Access-Control-Allow-Credentials"]).toBe("true");
  });

  it("fails closed for unlisted origins (never credentials + *)", () => {
    setEnv({ CORS_ORIGINS: "https://www.pridehaven.xyz", NODE_ENV: "production" });
    expect(isAllowedOrigin("https://evil.example")).toBe(false);
    expect(corsHeaders(reqWithOrigin("https://evil.example"))).toEqual({});
    expect(corsHeaders(reqWithOrigin(null))).toEqual({});
  });

  it("supports legacy FRONTEND_ORIGIN variables", () => {
    setEnv({ NODE_ENV: "production", FRONTEND_ORIGIN: "https://legacy.example" });
    expect(isAllowedOrigin("https://legacy.example")).toBe(true);
  });

  it("never trusts the `null` origin, even when literally configured", () => {
    setEnv({ CORS_ORIGINS: "https://www.pridehaven.xyz, null", NODE_ENV: "production" });
    expect(isAllowedOrigin("null")).toBe(false);
    expect(corsHeaders(reqWithOrigin("null"))).toEqual({});
  });
});

describe("public CORS", () => {
  it("reflects any origin without credentials only when explicitly opened", () => {
    setEnv({ CORS_ORIGINS: "*", NODE_ENV: "production" });
    const headers = publicCorsHeaders(reqWithOrigin("https://anything.example"));
    expect(headers["Access-Control-Allow-Origin"]).toBe("https://anything.example");
    expect(headers["Access-Control-Allow-Credentials"]).toBeUndefined();
    // Credentialed endpoints still fail closed for that origin.
    expect(corsHeaders(reqWithOrigin("https://anything.example"))).toEqual({});
  });

  it("stays closed by default", () => {
    setEnv({ CORS_ORIGINS: "https://www.pridehaven.xyz", NODE_ENV: "production" });
    expect(publicCorsHeaders(reqWithOrigin("https://other.example"))).toEqual({});
  });

  it("never reflects `null`, even in public-open mode", () => {
    setEnv({ CORS_ORIGINS: "*", NODE_ENV: "production" });
    expect(publicCorsHeaders(reqWithOrigin("null"))).toEqual({});
  });
});
