import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { config, proxy } from "@/proxy";

const FRONTEND = "https://staff-portal-dev-v1.vercel.app";
const KEYS = ["CORS_ORIGINS", "CORS_PUBLIC_OPEN", "NODE_ENV"] as const;
const saved = new Map<string, string | undefined>();
function setEnv(vars: Record<string, string>) {
  for (const k of KEYS) if (!saved.has(k)) saved.set(k, process.env[k]);
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, vars);
}
afterEach(() => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  saved.clear();
});

function req(path: string, origin?: string, method = "GET") {
  return new NextRequest(`https://api.example.test${path}`, { method, headers: origin ? { origin } : {} });
}

describe("proxy (CORS for framework-generated responses)", () => {
  it("only runs for /api/*", () => {
    expect(config.matcher).toBe("/api/:path*");
  });

  it("adds the credentialed CORS headers for the allowed origin, without changing the response", () => {
    setEnv({ CORS_ORIGINS: FRONTEND, NODE_ENV: "production" });
    const res = proxy(req("/api/anything", FRONTEND));
    expect(res.status).toBe(200); // NextResponse.next() — downstream decides the real status
    expect(res.headers.get("access-control-allow-origin")).toBe(FRONTEND);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("access-control-expose-headers")).toMatch(/X-Request-Id/);
  });

  it("adds nothing for disallowed, null or missing origins (fail closed)", () => {
    setEnv({ CORS_ORIGINS: FRONTEND, NODE_ENV: "production" });
    for (const origin of ["https://evil.example", "null", undefined]) {
      const res = proxy(req("/api/staff", origin));
      expect(res.headers.get("access-control-allow-origin"), String(origin)).toBeNull();
      expect(res.headers.get("access-control-allow-credentials"), String(origin)).toBeNull();
    }
  });

  it("is never `*` with credentials", () => {
    setEnv({ CORS_ORIGINS: "*", NODE_ENV: "production" });
    const authed = proxy(req("/api/staff", "https://anything.example"));
    expect(authed.headers.get("access-control-allow-origin")).toBeNull();
    const pub = proxy(req("/api/public/applications", "https://anything.example"));
    expect(pub.headers.get("access-control-allow-origin")).toBe("https://anything.example");
    expect(pub.headers.get("access-control-allow-credentials")).toBeNull();
  });
});
