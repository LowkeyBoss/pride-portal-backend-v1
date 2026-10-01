import { afterEach, describe, expect, it } from "vitest";
import {
  corsInvalidEntryCount,
  corsOrigins,
  corsPublicOpen,
  frontendBaseUrl,
  parseOriginList,
} from "@/lib/env";

const KEYS = [
  "CORS_ORIGINS",
  "CORS_PUBLIC_OPEN",
  "FRONTEND_ORIGIN",
  "FRONTEND_ORIGIN_STAGING",
  "FRONTEND_ORIGIN_DEV",
  "FRONTEND_URL",
  "NODE_ENV",
] as const;
const saved = new Map<string, string | undefined>();

function setEnv(vars: Partial<Record<(typeof KEYS)[number], string | undefined>>) {
  for (const k of KEYS) if (!saved.has(k)) saved.set(k, process.env[k]);
  for (const k of KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(vars)) if (v !== undefined) process.env[k] = v;
}

afterEach(() => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  saved.clear();
});

describe("parseOriginList", () => {
  it("accepts commas, semicolons, spaces and newlines as separators", () => {
    expect(
      parseOriginList("https://a.example, https://b.example;https://c.example\nhttps://d.example  https://e.example"),
    ).toEqual([
      "https://a.example",
      "https://b.example",
      "https://c.example",
      "https://d.example",
      "https://e.example",
    ]);
  });

  it("tolerates quotes and JSON-array style values pasted into a dashboard", () => {
    expect(parseOriginList('"https://a.example","https://b.example"')).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
    expect(parseOriginList('["https://a.example", "https://b.example"]')).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
    expect(parseOriginList("'https://a.example'")).toEqual(["https://a.example"]);
  });

  it("reduces entries to canonical origins (path, slash, case, default port)", () => {
    expect(parseOriginList("https://staff-portal-dev-v1.vercel.app/")).toEqual([
      "https://staff-portal-dev-v1.vercel.app",
    ]);
    expect(parseOriginList("https://app.example.com/login?x=1#top")).toEqual(["https://app.example.com"]);
    expect(parseOriginList("HTTPS://App.Example.com:443")).toEqual(["https://app.example.com"]);
    expect(parseOriginList("http://localhost:3000")).toEqual(["http://localhost:3000"]);
    expect(parseOriginList("https://app.example.com:8443")).toEqual(["https://app.example.com:8443"]);
  });

  it("drops anything that is not an http(s) origin instead of silently never matching", () => {
    expect(parseOriginList("staff-portal-dev-v1.vercel.app")).toEqual([]);
    expect(parseOriginList("localhost:3000")).toEqual([]);
    expect(parseOriginList("ftp://files.example")).toEqual([]);
    expect(parseOriginList("javascript:alert(1)")).toEqual([]);
    expect(parseOriginList("   ,,  ;; ")).toEqual([]);
    expect(parseOriginList(undefined)).toEqual([]);
  });

  it("passes the literals * and null through so the CORS layer can refuse them", () => {
    expect(parseOriginList("*")).toEqual(["*"]);
    expect(parseOriginList("NULL, https://a.example")).toEqual(["null", "https://a.example"]);
  });
});

describe("corsOrigins / frontendBaseUrl", () => {
  it("prefers CORS_ORIGINS over the legacy variables", () => {
    setEnv({ NODE_ENV: "production", CORS_ORIGINS: "https://new.example", FRONTEND_ORIGIN: "https://old.example" });
    expect(corsOrigins()).toEqual(["https://new.example"]);
  });

  it("falls back to the legacy variables when CORS_ORIGINS is empty", () => {
    setEnv({ NODE_ENV: "production", FRONTEND_ORIGIN: "https://old.example", FRONTEND_ORIGIN_STAGING: "https://stg.example" });
    expect(corsOrigins()).toEqual(["https://old.example", "https://stg.example"]);
  });

  it("adds localhost ONLY outside production, and nothing when unconfigured in production", () => {
    setEnv({ NODE_ENV: "development" });
    expect(corsOrigins()).toEqual(["http://localhost:3000"]);
    setEnv({ NODE_ENV: "production" });
    expect(corsOrigins()).toEqual([]);
  });

  it("deduplicates", () => {
    setEnv({ NODE_ENV: "production", CORS_ORIGINS: "https://a.example,https://a.example/" });
    expect(corsOrigins()).toEqual(["https://a.example"]);
  });

  it("uses FRONTEND_URL, else the first CORS origin, as the OAuth redirect base", () => {
    setEnv({ NODE_ENV: "production", CORS_ORIGINS: "https://one.example,https://two.example" });
    expect(frontendBaseUrl()).toBe("https://one.example");
    setEnv({ NODE_ENV: "production", CORS_ORIGINS: "https://one.example,https://two.example", FRONTEND_URL: "https://two.example/app" });
    expect(frontendBaseUrl()).toBe("https://two.example");
    setEnv({ NODE_ENV: "production" });
    expect(frontendBaseUrl()).toBe("");
  });

  it("counts malformed entries for diagnostics", () => {
    setEnv({ NODE_ENV: "production", CORS_ORIGINS: "https://ok.example, not-an-origin, ftp://x" });
    expect(corsInvalidEntryCount()).toBe(2);
  });

  it("opens PUBLIC (credential-less) CORS only when explicitly requested", () => {
    setEnv({ NODE_ENV: "production", CORS_ORIGINS: "https://a.example" });
    expect(corsPublicOpen()).toBe(false);
    setEnv({ NODE_ENV: "production", CORS_ORIGINS: "*" });
    expect(corsPublicOpen()).toBe(true);
    setEnv({ NODE_ENV: "production", CORS_ORIGINS: "https://a.example", CORS_PUBLIC_OPEN: "true" });
    expect(corsPublicOpen()).toBe(true);
  });
});
