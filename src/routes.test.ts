/**
 * Route inventory + cross-cutting guarantees that hold for EVERY API route.
 * No database needed: unauthenticated requests are refused before any query,
 * and preflights never touch storage.
 *
 * Adding, removing or re-exposing a route changes the inventory below, so the
 * change shows up in review — nothing becomes reachable by accident.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ENV = process.env as Record<string, string | undefined>;
const saved = { ...ENV };
const FRONTEND = "https://staff-portal-dev-v1.vercel.app";
const BOOTSTRAP_ENV_KEYS = [
  "BOOTSTRAP_ENABLED",
  "BOOTSTRAP_EXECUTION_ENABLED",
  "BOOTSTRAP_APPROVAL_REFERENCE",
  "BOOTSTRAP_MFA_SECRET",
  "BOOTSTRAP_ALLOW_PRODUCTION",
  "BOOTSTRAP_ALLOW_LOCAL",
] as const;

beforeAll(() => {
  ENV.NODE_ENV = "production";
  ENV.AUTH_SECRET = "routes-test-secret-long-enough";
  ENV.CORS_ORIGINS = FRONTEND;
  delete ENV.CORS_PUBLIC_OPEN;
  delete ENV.MONGODB_URI;
  for (const key of BOOTSTRAP_ENV_KEYS) delete ENV[key];
});
afterAll(() => {
  for (const k of ["NODE_ENV", "AUTH_SECRET", "CORS_ORIGINS", "CORS_PUBLIC_OPEN", "MONGODB_URI", ...BOOTSTRAP_ENV_KEYS]) {
    if (saved[k] === undefined) delete ENV[k];
    else ENV[k] = saved[k];
  }
});

type Access = "session" | "public" | "disabled";
/** [url pattern, exported methods, access] — the authoritative route table. */
const ROUTES: [string, string, Access][] = [
  ["/api/[...path]", "GET,POST,PUT,PATCH,DELETE", "public"], // JSON 404 for unknown paths
  ["/api/admin/login-history", "GET", "session"],
  ["/api/admin/sessions", "GET,POST", "session"],
  ["/api/analytics", "GET", "session"],
  ["/api/announcements", "GET,POST", "session"],
  ["/api/announcements/[id]", "PATCH,DELETE", "session"],
  ["/api/announcements/[id]/read", "POST", "session"],
  ["/api/applications", "GET,POST,PATCH", "session"],
  ["/api/applications/privacy", "GET,PUT", "session"],
  ["/api/applications/submissions", "GET,PATCH", "session"],
  ["/api/audit", "GET", "session"],
  ["/api/auth/discord", "GET", "public"],
  ["/api/auth/discord/callback", "GET", "public"],
  ["/api/auth/impersonation", "POST,DELETE", "session"],
  ["/api/auth/login", "POST", "public"],
  ["/api/auth/login-history", "GET", "session"],
  ["/api/auth/logout", "POST", "public"],
  ["/api/auth/password", "POST", "session"],
  ["/api/auth/session", "GET", "public"],
  ["/api/auth/session/renew", "POST", "session"],
  ["/api/auth/sessions", "GET,POST,PATCH,DELETE", "session"],
  ["/api/backgrounds", "GET,POST", "session"],
  ["/api/bootstrap/access", "POST", "disabled"],
  ["/api/bootstrap/execute", "POST", "disabled"],
  ["/api/bootstrap/initialize", "POST", "disabled"],
  ["/api/bootstrap/plan", "GET", "disabled"],
  ["/api/calendar-events", "GET,POST,PATCH,DELETE", "session"],
  ["/api/changelogs", "GET,POST,PATCH,DELETE", "session"],
  ["/api/commendations", "GET,POST", "session"],
  ["/api/commendations/[id]", "DELETE", "session"],
  ["/api/dashboard/summary", "GET", "session"],
  ["/api/documents", "GET,POST,PATCH,DELETE", "session"],
  ["/api/documents/bookmarks", "GET,POST", "session"],
  ["/api/documents/collaborators", "POST,PATCH,DELETE", "session"],
  ["/api/documents/order", "PATCH", "session"],
  ["/api/documents/revisions", "GET,POST", "session"],
  ["/api/evaluation-schedules", "GET,POST,PATCH", "session"],
  ["/api/evaluations", "GET,POST", "session"],
  ["/api/evaluations/templates", "GET", "session"],
  ["/api/health", "GET", "public"],
  ["/api/media/sign", "POST", "session"],
  ["/api/notifications", "GET,PATCH", "session"],
  ["/api/permissions", "GET,PUT,DELETE", "session"],
  ["/api/permissions/effective", "GET", "session"],
  ["/api/permissions/targets", "GET", "session"],
  ["/api/profile-links", "GET,POST,PATCH,DELETE", "session"],
  ["/api/public/applications", "GET,POST", "public"],
  ["/api/records", "GET,POST,PATCH", "session"],
  ["/api/requests", "GET,POST,PATCH", "session"],
  ["/api/search", "GET", "session"],
  ["/api/settings", "GET,PUT", "session"],
  ["/api/staff", "GET,POST", "session"],
  ["/api/staff-records", "GET,POST,PATCH,DELETE", "session"],
  ["/api/staff/[id]", "GET,PATCH", "session"],
  ["/api/staff/[id]/applications", "GET", "session"],
  ["/api/staff/activity", "GET", "session"],
  ["/api/staff/administration", "PATCH", "session"],
  ["/api/staff/history", "GET,POST,PATCH,DELETE", "session"],
  ["/api/suggestions", "GET,POST,PATCH", "session"],
  ["/api/suggestions/[id]/vote", "POST,DELETE", "session"],
  ["/api/teams", "GET,POST", "session"],
  ["/api/teams/[id]", "PATCH,DELETE", "session"],
  ["/api/teams/[id]/bulletins", "GET,POST", "session"],
  ["/api/teams/[id]/members", "GET,POST,DELETE", "session"],
  ["/api/training", "GET,POST", "session"],
  ["/api/training/assignments", "GET,POST", "session"],
  ["/api/training/catalog", "GET,POST,PATCH,DELETE", "session"],
];

const API_DIR = path.resolve(process.cwd(), "src/app/api");
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );
}
const routeFiles = walk(API_DIR).filter((f) => f.endsWith(`${path.sep}route.ts`));
const urlOf = (file: string) =>
  `/api/${path.relative(API_DIR, path.dirname(file)).split(path.sep).join("/")}`.replace(/\/$/, "");
const fileOf = (url: string) => path.join(API_DIR, url.replace(/^\/api\//, ""), "route.ts");
const concrete = (url: string) => url.replace("[...path]", "does/not/exist").replace("[id]", "x");

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

describe("route inventory", () => {
  it("matches the reviewed route table exactly (no route appears or disappears silently)", () => {
    expect(routeFiles.map(urlOf).sort()).toEqual(ROUTES.map(([u]) => u).sort());
    expect(ROUTES).toHaveLength(67);
  });

  it("implements every method+path pair in the authoritative frontend contract", () => {
    const contract = readFileSync(path.resolve(process.cwd(), "frontendcontract"), "utf8");
    const inventory = contract.split("## 4. Complete API Endpoint Inventory", 2)[1]?.split("---\n## 5.", 1)[0] ?? "";
    const required = inventory.split("\n").flatMap((line) => {
      const match = /^\|\s*\d+\s*\|\s*(GET|POST|PATCH|PUT|DELETE)\s*\|\s*`([^`]+)`/.exec(line);
      if (!match) return [];
      const endpoint = match[2].split("?")[0].replace(/^\//, "").replace(/\{[^}]+\}/g, "[id]");
      return [`${match[1]} /api/${endpoint}`];
    }).sort();
    const implemented = ROUTES.flatMap(([url, methods]) => methods.split(",").map((method) => `${method} ${url}`)).sort();
    expect(required).toHaveLength(83);
    expect(implemented).toEqual(expect.arrayContaining(required));
  });

  it("exposes exactly the documented HTTP methods on every route", async () => {
    for (const [url, methods] of ROUTES) {
      const mod = (await import(/* @vite-ignore */ fileOf(url))) as Record<string, unknown>;
      const exported = METHODS.filter((m) => typeof mod[m] === "function");
      expect(exported.join(","), url).toBe(methods);
      expect(typeof mod.OPTIONS, `${url} OPTIONS`).toBe("function");
      expect(mod.dynamic, `${url} dynamic`).toBe("force-dynamic");
      expect(mod.runtime, `${url} runtime`).toBe("nodejs");
    }
  });

  it("contains no enabled setup / seed / register / reset / debug style routes", () => {
    const forbidden = /^(setup|bootstrap|init|initialize|install|seed|register|signup|sign-up|reset|forgot-password|forgot|recover|debug|test|dev|migrate|migration|admin-create|create-owner|create-admin)$/i;
    // These four routes are an explicit, tested exception: they are disabled
    // by default and have their own fail-closed tests below. No other
    // provisioning route may appear.
    const disabledBootstrapRoutes = new Set([
      "/api/bootstrap/access",
      "/api/bootstrap/execute",
      "/api/bootstrap/initialize",
      "/api/bootstrap/plan",
    ]);
    for (const file of routeFiles) {
      const url = urlOf(file);
      if (disabledBootstrapRoutes.has(url)) continue;
      const segments = url.split("/").filter(Boolean);
      for (const seg of segments) expect(seg, url).not.toMatch(forbidden);
    }
  });

  it("keeps the bootstrap exception unavailable without explicit approval", async () => {
    for (const [url, methods, access] of ROUTES.filter(([, , access]) => access === "disabled")) {
      const mod = (await import(/* @vite-ignore */ fileOf(url))) as Record<
        string,
        (r: Request, c?: unknown) => Promise<Response>
      >;
      for (const method of methods.split(",")) {
        const res = await mod[method](
          new Request(`https://api.example.test${url}`, {
            method,
            headers: { origin: FRONTEND, "content-type": "application/json" },
            body: method === "GET" ? undefined : "{}",
          }),
          { params: Promise.resolve({}) },
        );
        expect(res.status, `${method} ${url}`).toBe(404);
        expect(await res.json(), `${method} ${url}`).toEqual({ error: "No such API route.", code: "not_found" });
      }
    }
  });

  it("serves every route only under the dedicated /api prefix", () => {
    for (const file of routeFiles) expect(urlOf(file).startsWith("/api/")).toBe(true);
  });
});

describe("preflight on every route", () => {
  it("allowed origin -> 204 with the exact origin, credentials, methods, headers and Vary", async () => {
    for (const [url] of ROUTES) {
      const { OPTIONS } = (await import(/* @vite-ignore */ fileOf(url))) as {
        OPTIONS: (r: Request) => Promise<Response>;
      };
      const res = await OPTIONS(
        new Request(`https://api.example.test${concrete(url)}`, {
          method: "OPTIONS",
          headers: {
            origin: FRONTEND,
            "access-control-request-method": "POST",
            "access-control-request-headers": "content-type,x-csrf-token",
          },
        }),
      );
      expect(res.status, url).toBe(204);
      expect(res.headers.get("access-control-allow-origin"), url).toBe(FRONTEND);
      expect(res.headers.get("access-control-allow-credentials"), url).toBe("true");
      expect(res.headers.get("access-control-allow-methods"), url).toContain("POST");
      expect(res.headers.get("access-control-allow-headers")?.toLowerCase(), url).toContain("x-csrf-token");
      expect(res.headers.get("vary"), url).toMatch(/origin/i);
    }
  });

  it("disallowed / null / missing origin -> 403 with no CORS headers", async () => {
    for (const [url] of ROUTES) {
      const { OPTIONS } = (await import(/* @vite-ignore */ fileOf(url))) as {
        OPTIONS: (r: Request) => Promise<Response>;
      };
      for (const origin of ["https://evil.example", "null", undefined]) {
        const res = await OPTIONS(
          new Request(`https://api.example.test${concrete(url)}`, {
            method: "OPTIONS",
            headers: origin ? { origin, "access-control-request-method": "POST" } : {},
          }),
        );
        expect(res.status, `${url} origin=${origin}`).toBe(403);
        expect(res.headers.get("access-control-allow-origin"), `${url} origin=${origin}`).toBeNull();
        expect(res.headers.get("access-control-allow-credentials"), `${url} origin=${origin}`).toBeNull();
      }
    }
  });
});

describe("authentication is required on every non-public handler (fail closed)", () => {
  const protectedRoutes = ROUTES.filter(([, , access]) => access === "session");

  it("refuses requests without credentials with 401 + the error contract + CORS headers", async () => {
    let checked = 0;
    for (const [url, methods] of protectedRoutes) {
      const mod = (await import(/* @vite-ignore */ fileOf(url))) as Record<
        string,
        (r: Request, c?: unknown) => Promise<Response>
      >;
      for (const method of methods.split(",")) {
        const res = await mod[method](
          new Request(`https://api.example.test${concrete(url)}`, {
            method,
            headers: { origin: FRONTEND, "content-type": "application/json" },
            body: method === "GET" ? undefined : "{}",
          }),
          { params: Promise.resolve({ id: "x" }) },
        );
        const label = `${method} ${url}`;
        expect(res.status, label).toBe(401);
        expect(await res.json(), label).toEqual({ error: "Authentication required.", code: "unauthorized" });
        expect(res.headers.get("access-control-allow-origin"), label).toBe(FRONTEND);
        expect(res.headers.get("access-control-allow-credentials"), label).toBe("true");
        expect(res.headers.get("cache-control"), label).toContain("no-store");
        expect(res.headers.get("x-request-id"), label).toBeTruthy();
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(90);
  });

  it("refuses forged Bearer tokens and tampered session cookies", async () => {
    const { GET } = (await import("@/app/api/staff/route")) as unknown as {
      GET: (r: Request) => Promise<Response>;
    };
    const attempts: Record<string, string>[] = [
      { authorization: "Bearer not.a.token" },
      { authorization: "Bearer " },
      { authorization: "Basic dXNlcjpwYXNz" },
      { cookie: "ph_session=forged.value" },
      { cookie: "ph_session=" },
    ];
    for (const headers of attempts) {
      const res = await GET(new Request("https://api.example.test/api/staff", { headers }));
      expect(res.status, JSON.stringify(headers)).toBe(401);
    }
  });

  it("does not leak stack traces or internals in any 401", async () => {
    const { GET } = (await import("@/app/api/audit/route")) as unknown as {
      GET: (r: Request) => Promise<Response>;
    };
    const text = await (await GET(new Request("https://api.example.test/api/audit"))).text();
    expect(text).not.toMatch(/at\s+\S+\s+\(|node_modules|\/src\/|MONGODB|AUTH_SECRET/);
  });
});

describe("unknown API paths (catch-all)", () => {
  it("return the JSON error contract with CORS headers, for every method", async () => {
    const mod = (await import("@/app/api/[...path]/route")) as unknown as Record<
      string,
      (r: Request) => Promise<Response>
    >;
    for (const method of METHODS) {
      const res = await mod[method](
        new Request("https://api.example.test/api/setup", { method, headers: { origin: FRONTEND } }),
      );
      expect(res.status, method).toBe(404);
      expect(await res.json(), method).toEqual({ error: "No such API route.", code: "not_found" });
      expect(res.headers.get("access-control-allow-origin"), method).toBe(FRONTEND);
    }
  });
});
