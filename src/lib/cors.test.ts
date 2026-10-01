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

import {
  CORS_EXPOSE_HEADERS,
  corsDiagnostics,
  corsHeadersForPath,
  isPublicPath,
} from "@/lib/cors";
import { preflight, publicPreflight } from "@/lib/http";

const PROD_FRONTEND = "https://staff-portal-dev-v1.vercel.app";

function reqTo(path: string, headers: Record<string, string>): Request {
  return new Request(`https://api.example.test${path}`, { headers });
}

describe("production frontend origin", () => {
  it("is recognised exactly, with credentials and a proper Vary", () => {
    setEnv({ CORS_ORIGINS: PROD_FRONTEND, NODE_ENV: "production" });
    const headers = corsHeaders(reqWithOrigin(PROD_FRONTEND));
    expect(headers["Access-Control-Allow-Origin"]).toBe(PROD_FRONTEND);
    expect(headers["Access-Control-Allow-Credentials"]).toBe("true");
    expect(headers["Access-Control-Allow-Methods"]).toContain("POST");
    expect(headers["Access-Control-Allow-Headers"]).toMatch(/X-CSRF-Token/);
    expect(headers["Access-Control-Allow-Headers"]).toMatch(/X-Requested-With/);
    expect(headers["Access-Control-Expose-Headers"]).toBe(CORS_EXPOSE_HEADERS);
    expect(headers["Access-Control-Allow-Origin"]).not.toBe("*");
  });

  it("accepts the origin however the env value was typed (trailing slash, quotes, case)", () => {
    for (const typed of [`${PROD_FRONTEND}/`, `"${PROD_FRONTEND}"`, "HTTPS://Staff-Portal-Dev-V1.vercel.app", ` ${PROD_FRONTEND}\n`]) {
      setEnv({ CORS_ORIGINS: typed, NODE_ENV: "production" });
      expect(isAllowedOrigin(PROD_FRONTEND), typed).toBe(true);
    }
  });

  it("rejects look-alike origins (sibling/parent hosts, downgrade, port, suffix tricks)", () => {
    setEnv({ CORS_ORIGINS: PROD_FRONTEND, NODE_ENV: "production" });
    for (const evil of [
      "https://evil.staff-portal-dev-v1.vercel.app",
      "https://staff-portal-dev-v1.vercel.app.evil.com",
      "https://staff-portal-dev-v1-evil.vercel.app",
      "https://vercel.app",
      "http://staff-portal-dev-v1.vercel.app",
      "https://staff-portal-dev-v1.vercel.app:8443",
      "https://staff-portal-dev-v1.vercel.app/",
      "null",
      "",
    ]) {
      expect(isAllowedOrigin(evil), evil).toBe(false);
      expect(corsHeaders(reqWithOrigin(evil || null)), evil).toEqual({});
    }
  });

  it("matches the Origin header case-insensitively but always echoes the canonical form", () => {
    setEnv({ CORS_ORIGINS: PROD_FRONTEND, NODE_ENV: "production" });
    const headers = corsHeaders(reqWithOrigin("HTTPS://STAFF-PORTAL-DEV-V1.VERCEL.APP"));
    expect(headers["Access-Control-Allow-Origin"]).toBe(PROD_FRONTEND);
  });
});

describe("preflight header negotiation", () => {
  it("adds benign extra request headers the browser announces, deduplicated", () => {
    setEnv({ CORS_ORIGINS: PROD_FRONTEND, NODE_ENV: "production" });
    const headers = corsHeaders(
      reqTo("/api/staff", {
        origin: PROD_FRONTEND,
        "access-control-request-headers": "content-type, x-request-id, X-CSRF-Token, x-client-version",
      }),
    );
    const allowed = headers["Access-Control-Allow-Headers"].split(",").map((h) => h.trim().toLowerCase());
    expect(allowed).toEqual(expect.arrayContaining(["content-type", "x-csrf-token", "x-requested-with", "authorization", "x-request-id", "x-client-version"]));
    expect(new Set(allowed).size).toBe(allowed.length);
  });

  it("never reflects invalid or wildcard header names (no response splitting)", () => {
    setEnv({ CORS_ORIGINS: PROD_FRONTEND, NODE_ENV: "production" });
    const headers = corsHeaders(
      reqTo("/api/staff", {
        origin: PROD_FRONTEND,
        "access-control-request-headers": "*, bad header, x-ok, evil;x, a\"b, (paren)",
      }),
    );
    const allowed = headers["Access-Control-Allow-Headers"];
    expect(allowed).toContain("x-ok");
    expect(allowed).not.toContain("*");
    expect(allowed).not.toContain("bad header");
    expect(allowed).not.toContain("evil");
    expect(allowed).not.toContain("paren");
    expect(allowed).not.toContain('"');
  });

  it("does not negotiate anything for disallowed origins", () => {
    setEnv({ CORS_ORIGINS: PROD_FRONTEND, NODE_ENV: "production" });
    expect(
      corsHeaders(reqTo("/api/staff", { origin: "https://evil.example", "access-control-request-headers": "x-anything" })),
    ).toEqual({});
  });
});

describe("preflight responses", () => {
  it("204 + credentialed headers + Vary for the allowed origin", () => {
    setEnv({ CORS_ORIGINS: PROD_FRONTEND, NODE_ENV: "production" });
    const res = preflight(reqTo("/api/auth/login", { origin: PROD_FRONTEND, "access-control-request-method": "POST" }));
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(PROD_FRONTEND);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("vary")).toMatch(/Origin/);
  });

  it("403 JSON with NO CORS headers for disallowed, null and missing origins", async () => {
    setEnv({ CORS_ORIGINS: PROD_FRONTEND, NODE_ENV: "production" });
    for (const origin of ["https://evil.example", "null", undefined]) {
      const res = preflight(reqTo("/api/auth/login", origin ? { origin } : {}));
      expect(res.status, String(origin)).toBe(403);
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
      expect(res.headers.get("access-control-allow-credentials")).toBeNull();
      expect(await res.json()).toEqual({ error: "Origin is not allowed.", code: "forbidden" });
    }
  });

  it("public preflight mirrors the public policy (closed by default)", () => {
    setEnv({ CORS_ORIGINS: PROD_FRONTEND, NODE_ENV: "production" });
    expect(publicPreflight(reqTo("/api/public/applications", { origin: "https://other.example" })).status).toBe(403);
    expect(publicPreflight(reqTo("/api/public/applications", { origin: PROD_FRONTEND })).status).toBe(204);
    setEnv({ CORS_ORIGINS: "*", NODE_ENV: "production" });
    const open = publicPreflight(reqTo("/api/public/applications", { origin: "https://other.example" }));
    expect(open.status).toBe(204);
    expect(open.headers.get("access-control-allow-credentials")).toBeNull();
  });
});

describe("path-based policy selection", () => {
  it("treats only /api/health and /api/public/* as public", () => {
    expect(isPublicPath("/api/health")).toBe(true);
    expect(isPublicPath("/api/public/applications")).toBe(true);
    expect(isPublicPath("/api/staff")).toBe(false);
    expect(isPublicPath("/api/healthz")).toBe(false);
    expect(isPublicPath("/api/publicity")).toBe(false);
  });

  it("never grants credentialed access to unknown origins on public paths, even in public-open mode", () => {
    setEnv({ CORS_ORIGINS: "*", NODE_ENV: "production" });
    const pub = corsHeadersForPath(reqTo("/api/public/applications", { origin: "https://anything.example" }));
    expect(pub["Access-Control-Allow-Origin"]).toBe("https://anything.example");
    expect(pub["Access-Control-Allow-Credentials"]).toBeUndefined();
    expect(corsHeadersForPath(reqTo("/api/staff", { origin: "https://anything.example" }))).toEqual({});
  });
});

describe("corsDiagnostics", () => {
  it("reports the configuration and whether a given origin is recognised", () => {
    setEnv({ CORS_ORIGINS: `${PROD_FRONTEND}, nonsense`, NODE_ENV: "production" });
    expect(corsDiagnostics()).toMatchObject({
      credentials: true,
      configuredOrigins: 1,
      invalidEntries: 1,
      publicOpen: false,
    });
    // The allow-list itself is never published by the unauthenticated health probe.
    expect(JSON.stringify(corsDiagnostics())).not.toContain(PROD_FRONTEND);
    expect("allowedOrigins" in corsDiagnostics()).toBe(false);
    expect(corsDiagnostics(PROD_FRONTEND)).toMatchObject({ checkedOrigin: PROD_FRONTEND, originAllowed: true });
    expect(corsDiagnostics("https://evil.example")).toMatchObject({ originAllowed: false });
    expect("originAllowed" in corsDiagnostics()).toBe(false);
  });
});
