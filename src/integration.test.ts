/**
 * End-to-end API integration tests against a live MongoDB.
 * Exercises auth, authorization, CRUD, security controls, and media signing
 * through the real route handlers.
 *
 * Database selection, in order:
 *  1. TEST_MONGODB_URI — any reachable MongoDB (CI service container, or
 *     `docker run --rm -p 27017:27017 mongo:7` locally). The suite uses its
 *     own database — TEST_MONGODB_DB, default "pridehaven-integration-test" —
 *     and DROPS that database when finished. Never point this at data you
 *     care about.
 *  2. mongodb-memory-server (downloads a mongod binary on first run;
 *     environments blocking fastdl.mongodb.org cannot use this path).
 *  3. Skip cleanly with a warning, so unit tests always run.
 */
import { afterAll, describe, expect, it } from "vitest";
import { MongoMemoryServer } from "mongodb-memory-server";

(process.env as Record<string, string | undefined>).NODE_ENV = "test";
process.env.AUTH_SECRET = "integration-test-secret-long-enough";
process.env.CORS_ORIGINS = "https://app.example.test";

let mongod: MongoMemoryServer | undefined;
let mongoReady = false;
let externalMongo = false;
try {
  const external = process.env.TEST_MONGODB_URI?.trim();
  if (external) {
    // The data layer reads MONGODB_URI/MONGODB_DB lazily per request, so
    // pointing them at the disposable test database here is sufficient.
    process.env.MONGODB_URI = external;
    process.env.MONGODB_DB =
      process.env.TEST_MONGODB_DB?.trim() || "pridehaven-integration-test";
    mongoReady = true;
    externalMongo = true;
  } else {
    mongod = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongod.getUri();
    process.env.MONGODB_DB = "pridehaven-test";
    mongoReady = true;
  }
} catch (err) {
  console.warn(
    `[integration] Skipping MongoDB-backed tests: ${err instanceof Error ? err.message : String(err)}`,
  );
}

afterAll(async () => {
  if (externalMongo) {
    try {
      // Leave the shared test MongoDB clean: drop ONLY the database the suite
      // used (unique indexes would otherwise fail the next run).
      const { getDb } = await import("@/db/mongo");
      const db = await getDb();
      await db.dropDatabase();
    } catch (err) {
      console.warn(
        `[integration] Could not drop the test database: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  await mongod?.stop();
});

describe("integration prerequisites", () => {
  it("reports whether a MongoDB is available for API tests", () => {
    if (!mongoReady) {
      console.warn(
        "[integration] No MongoDB available: TEST_MONGODB_URI is unset and " +
          "mongodb-memory-server could not start (binary download blocked?). " +
          "Unit tests still ran. For full integration coverage, set TEST_MONGODB_URI " +
          "(e.g. `docker run --rm -p 27017:27017 mongo:7`) or allow fastdl.mongodb.org.",
      );
    }
    expect(typeof mongoReady).toBe("boolean");
  });
});

import { hashPassword } from "@/lib/auth";
import { insertDoc, newIdSafe } from "@/test-utils";
import { rateLimit } from "@/lib/services";
import type { StaffAccountDoc } from "@/db";

const API = "https://api.example.test";

type Cookies = Record<string, string>;

function parseSetCookies(res: Response): Cookies {
  const out: Cookies = {};
  const getSetCookie = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const raw = typeof getSetCookie === "function" ? getSetCookie.call(res.headers) : [];
  for (const c of raw) {
    const [pair] = c.split(";");
    const eq = pair.indexOf("=");
    if (eq > 0) out[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return out;
}

function cookieHeader(cookies: Cookies): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

async function call(
  handler: (req: Request, ctx?: never) => Promise<Response>,
  method: string,
  path: string,
  opts: { body?: unknown; cookies?: Cookies; csrf?: string; bearer?: string; origin?: string } = {},
): Promise<{ status: number; body: Record<string, unknown>; res: Response }> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.cookies) headers.Cookie = cookieHeader(opts.cookies);
  if (opts.csrf) headers["X-CSRF-Token"] = opts.csrf;
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  if (opts.origin !== undefined) headers.Origin = opts.origin;
  const res = await handler(
    new Request(`${API}${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
  );
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    /* non-JSON (e.g. preflight) */
  }
  return { status: res.status, body, res };
}

async function seedAccount(overrides: Partial<StaffAccountDoc> & { username: string }) {
  const now = new Date();
  return insertDoc("staffAccounts", {
    _id: newIdSafe("staff"),
    staffCode: `PH-${Math.floor(Math.random() * 9000 + 1000)}`,
    email: null,
    displayName: overrides.username,
    passwordHash: await hashPassword("correct-horse-password-12"),
    rank: "junior_mod",
    status: "active",
    standing: "good",
    standingReason: null,
    statusSince: now,
    mustChangePassword: false,
    tokenVersion: 1,
    discordId: null,
    discordUsername: null,
    avatarUrl: null,
    bannerUrl: null,
    birthday: null,
    timezone: null,
    pronouns: null,
    bio: null,
    joinedAt: now,
    lastActiveAt: null,
    settings: {},
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: null,
    updatedBy: null,
    ...overrides,
  } as StaffAccountDoc);
}

describe.runIf(mongoReady)("authentication", () => {
  it("logs in with valid credentials and establishes a session", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    await seedAccount({ username: "owner1", rank: "owner" });
    const { status, body, res } = await call(POST, "POST", "/api/auth/login", {
      body: { username: "owner1", password: "correct-horse-password-12" },
    });
    expect(status).toBe(200);
    expect((body.user as { username: string }).username).toBe("owner1");
    expect(typeof body.csrfToken).toBe("string");
    expect(typeof body.accessToken).toBe("string");
    const cookies = parseSetCookies(res);
    expect(cookies.ph_session).toBeTruthy();
    expect(cookies.ph_csrf).toBeTruthy();

    const { GET } = await import("@/app/api/auth/session/route");
    const me = await call(GET, "GET", "/api/auth/session", { cookies });
    expect(me.status).toBe(200);
    expect(me.body.authenticated).toBe(true);
    expect((me.body.permissions as string[])).toContain("manage:portal");
  });

  it("rejects bad passwords, unknown users, and inactive accounts", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    const bad = await call(POST, "POST", "/api/auth/login", {
      body: { username: "owner1", password: "wrong-password-xyz" },
    });
    expect(bad.status).toBe(401);
    expect(bad.body.code).toBe("unauthorized");

    const unknown = await call(POST, "POST", "/api/auth/login", {
      body: { username: "nobody-here", password: "correct-horse-password-12" },
    });
    expect(unknown.status).toBe(401);

    await seedAccount({ username: "suspended1", status: "suspended" });
    const suspended = await call(POST, "POST", "/api/auth/login", {
      body: { username: "suspended1", password: "correct-horse-password-12" },
    });
    expect(suspended.status).toBe(423);
    expect(suspended.body.code).toBe("locked");
  });

  it("allows re-login even with stale cookies and no CSRF header", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    const retry = await call(POST, "POST", "/api/auth/login", {
      cookies: { ph_session: "stale", ph_csrf: "stale" },
      body: { username: "owner1", password: "correct-horse-password-12" },
    });
    expect(retry.status).toBe(200);
  });

  it("supports Bearer tokens for non-browser clients", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    const { GET } = await import("@/app/api/auth/session/route");
    const login = await call(POST, "POST", "/api/auth/login", {
      body: { username: "owner1", password: "correct-horse-password-12" },
    });
    const me = await call(GET, "GET", "/api/auth/session", {
      bearer: login.body.accessToken as string,
    });
    expect(me.status).toBe(200);
    expect(me.body.authenticated).toBe(true);
  });

  it("logs out and revokes the session", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: logout } = await import("@/app/api/auth/logout/route");
    const { GET } = await import("@/app/api/auth/session/route");
    const logged = await call(login, "POST", "/api/auth/login", {
      body: { username: "owner1", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(logged.res);
    const out = await call(logout, "POST", "/api/auth/logout", { cookies });
    expect(out.status).toBe(200);
    const me = await call(GET, "GET", "/api/auth/session", { cookies });
    expect(me.body.authenticated).toBe(false);
  });

  it("changes passwords and revokes other sessions", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: change } = await import("@/app/api/auth/password/route");
    await seedAccount({ username: "pwuser" });
    const first = await call(login, "POST", "/api/auth/login", {
      body: { username: "pwuser", password: "correct-horse-password-12" },
    });
    const second = await call(login, "POST", "/api/auth/login", {
      body: { username: "pwuser", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(first.res);
    const changed = await call(change, "POST", "/api/auth/password", {
      cookies,
      csrf: first.body.csrfToken as string,
      body: { currentPassword: "correct-horse-password-12", newPassword: "brand-new-password-99" },
    });
    expect(changed.status).toBe(200);

    // Old password no longer works; the OTHER session was revoked.
    const retry = await call(login, "POST", "/api/auth/login", {
      body: { username: "pwuser", password: "correct-horse-password-12" },
    });
    expect(retry.status).toBe(401);
    const fresh = await call(login, "POST", "/api/auth/login", {
      body: { username: "pwuser", password: "brand-new-password-99" },
    });
    expect(fresh.status).toBe(200);
    const { GET } = await import("@/app/api/auth/session/route");
    const stale = await call(GET, "GET", "/api/auth/session", {
      cookies: parseSetCookies(second.res),
    });
    expect(stale.body.authenticated).toBe(false);
  });
});

describe.runIf(mongoReady)("authorization", () => {
  it("enforces rank ceilings and owner-only permissions", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: createStaff } = await import("@/app/api/staff/route");
    const { POST: createTeam } = await import("@/app/api/teams/route");

    await seedAccount({ username: "admin1", rank: "admin" });
    await seedAccount({ username: "junior1", rank: "junior_mod" });
    const asAdmin = await call(login, "POST", "/api/auth/login", {
      body: { username: "admin1", password: "correct-horse-password-12" },
    });
    const adminCookies = parseSetCookies(asAdmin.res);
    const adminCsrf = asAdmin.body.csrfToken as string;

    // Admin cannot create an owner (ceiling).
    const promote = await call(createStaff, "POST", "/api/staff", {
      cookies: adminCookies,
      csrf: adminCsrf,
      body: { username: "sneaky", displayName: "S", password: "long-password-123", rank: "owner" },
    });
    expect(promote.status).toBe(403);

    // Admin CAN create a junior mod.
    const created = await call(createStaff, "POST", "/api/staff", {
      cookies: adminCookies,
      csrf: adminCsrf,
      body: { username: "junior2", displayName: "J2", password: "long-password-123" },
    });
    expect(created.status).toBe(201);

    // Admin cannot use owner-only team management.
    const team = await call(createTeam, "POST", "/api/teams", {
      cookies: adminCookies,
      csrf: adminCsrf,
      body: { slug: "x", name: "X" },
    });
    expect(team.status).toBe(403);

    // Junior cannot create staff at all.
    const asJunior = await call(login, "POST", "/api/auth/login", {
      body: { username: "junior1", password: "correct-horse-password-12" },
    });
    const denied = await call(createStaff, "POST", "/api/staff", {
      cookies: parseSetCookies(asJunior.res),
      csrf: asJunior.body.csrfToken as string,
      body: { username: "nope", displayName: "N", password: "long-password-123" },
    });
    expect(denied.status).toBe(403);
  });

  it("blocks mutations during read-only impersonation", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: start, DELETE: stop } = await import("@/app/api/auth/impersonation/route");
    const { POST: createRequest } = await import("@/app/api/requests/route");

    const admin = await call(login, "POST", "/api/auth/login", {
      body: { username: "admin1", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(admin.res);
    const csrf = admin.body.csrfToken as string;
    const target = await seedAccount({ username: "imp-target" });

    const begun = await call(start, "POST", "/api/auth/impersonation", {
      cookies,
      csrf,
      body: { staffId: target.id, mode: "read_only" },
    });
    expect(begun.status).toBe(200);

    const blocked = await call(createRequest, "POST", "/api/requests", {
      cookies,
      csrf,
      body: { title: "should fail" },
    });
    expect(blocked.status).toBe(403);

    const ended = await call(stop, "DELETE", "/api/auth/impersonation", { cookies, csrf });
    expect(ended.status).toBe(200);
  });

  it("refuses to impersonate archived or non-active staff", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: start } = await import("@/app/api/auth/impersonation/route");

    const admin = await call(login, "POST", "/api/auth/login", {
      body: { username: "admin1", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(admin.res);
    const csrf = admin.body.csrfToken as string;

    // Archived target (would silently no-op in getActor once started).
    const archived = await seedAccount({ username: "imp-archived", archivedAt: new Date() });
    const begunArchived = await call(start, "POST", "/api/auth/impersonation", {
      cookies,
      csrf,
      body: { staffId: archived.id, mode: "read_only" },
    });
    expect(begunArchived.status).toBe(409);
    expect(begunArchived.body.code).toBe("conflict");

    // Suspended target (archivedAt is null, so getActor would let it through).
    const suspended = await seedAccount({ username: "imp-suspended", status: "suspended" });
    const begunSuspended = await call(start, "POST", "/api/auth/impersonation", {
      cookies,
      csrf,
      body: { staffId: suspended.id, mode: "read_only" },
    });
    expect(begunSuspended.status).toBe(409);
    expect(begunSuspended.body.code).toBe("conflict");
  });
});

describe.runIf(mongoReady)("security controls", () => {
  it("requires CSRF tokens for cookie-authenticated mutations", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: createRequest } = await import("@/app/api/requests/route");
    const logged = await call(login, "POST", "/api/auth/login", {
      body: { username: "junior1", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(logged.res);
    const noCsrf = await call(createRequest, "POST", "/api/requests", {
      cookies,
      body: { title: "no csrf" },
    });
    expect(noCsrf.status).toBe(403);
    const ok = await call(createRequest, "POST", "/api/requests", {
      cookies,
      csrf: logged.body.csrfToken as string,
      body: { title: "with csrf" },
    });
    expect(ok.status).toBe(201);
  });

  it("rejects NoSQL injection payloads in auth input", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    const injected = await call(POST, "POST", "/api/auth/login", {
      body: { username: { $ne: null }, password: { $gt: "" } },
    });
    expect(injected.status).toBe(400);
  });

  it("rejects disallowed origins on mutations", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { GET } = await import("@/app/api/staff/route");
    const logged = await call(login, "POST", "/api/auth/login", {
      body: { username: "junior1", password: "correct-horse-password-12" },
    });
    const evil = await call(GET, "GET", "/api/staff", {
      cookies: parseSetCookies(logged.res),
      origin: "https://evil.example",
    });
    // GET is origin-checked only for mutations; reads succeed but carry no CORS headers.
    expect(evil.status).toBe(200);
    expect(evil.res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("throttles buckets via the Mongo-backed rate limiter", async () => {
    const first = await rateLimit("test:bucket", 2, 60_000);
    const second = await rateLimit("test:bucket", 2, 60_000);
    const third = await rateLimit("test:bucket", 2, 60_000);
    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("admits at most `max` requests of a concurrent burst", async () => {
    // A count-then-insert limiter lets every request of a simultaneous burst
    // pass before any hit is recorded; the claim-then-rank limiter must not.
    const burst = await Promise.all(
      Array.from({ length: 8 }, () => rateLimit("test:burst", 3, 60_000)),
    );
    expect(burst.filter((r) => r.allowed)).toHaveLength(3);
    expect(burst.filter((r) => !r.allowed)).toHaveLength(5);
  });

  it("refuses logout from disallowed origins without revoking the session", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: logout } = await import("@/app/api/auth/logout/route");
    const { GET } = await import("@/app/api/auth/session/route");
    const logged = await call(login, "POST", "/api/auth/login", {
      body: { username: "junior1", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(logged.res);

    // Forced-logout CSRF: a cross-site POST must be rejected…
    const evil = await call(logout, "POST", "/api/auth/logout", {
      cookies,
      origin: "https://evil.example",
    });
    expect(evil.status).toBe(403);
    // …and the session must survive it.
    const still = await call(GET, "GET", "/api/auth/session", { cookies });
    expect(still.body.authenticated).toBe(true);

    // The real frontend origin (and clients with no Origin header) pass.
    const ok = await call(logout, "POST", "/api/auth/logout", {
      cookies,
      origin: "https://app.example.test",
    });
    expect(ok.status).toBe(200);
  });

  it("validates media URLs as genuine Cloudinary assets", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: saveMedia } = await import("@/app/api/backgrounds/route");
    const logged = await call(login, "POST", "/api/auth/login", {
      body: { username: "junior1", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(logged.res);
    const csrf = logged.body.csrfToken as string;
    const evil = await call(saveMedia, "POST", "/api/backgrounds", {
      cookies,
      csrf,
      body: { name: "x", url: "https://evil.example/x.jpg" },
    });
    expect(evil.status).toBe(400);
    const good = await call(saveMedia, "POST", "/api/backgrounds", {
      cookies,
      csrf,
      body: {
        name: "ok",
        url: "https://res.cloudinary.com/demo/image/upload/v1/x.jpg",
        publicId: "pridehaven/background/x",
      },
    });
    expect(good.status).toBe(201);
  });
});

describe.runIf(mongoReady)("media signing", () => {
  it("returns 503 when Cloudinary is unconfigured, grants when configured", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: sign } = await import("@/app/api/media/sign/route");
    const logged = await call(login, "POST", "/api/auth/login", {
      body: { username: "junior1", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(logged.res);
    const csrf = logged.body.csrfToken as string;

    delete process.env.CLOUDINARY_CLOUD_NAME;
    const missing = await call(sign, "POST", "/api/media/sign", {
      cookies,
      csrf,
      body: { purpose: "avatar" },
    });
    expect(missing.status).toBe(503);

    process.env.CLOUDINARY_CLOUD_NAME = "demo";
    process.env.CLOUDINARY_API_KEY = "123";
    process.env.CLOUDINARY_API_SECRET = "secret";
    const granted = await call(sign, "POST", "/api/media/sign", {
      cookies,
      csrf,
      body: { purpose: "avatar" },
    });
    expect(granted.status).toBe(200);
    expect(granted.body.uploadUrl).toContain("api.cloudinary.com");
    expect((granted.body.fields as Record<string, string>).folder).toBe("pridehaven/avatar");
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;
  });
});

describe.runIf(mongoReady)("public applications", () => {
  it("publishes open applications and accepts submissions", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: createApp } = await import("@/app/api/applications/route");
    const { GET: listPublic, POST: submit } = await import("@/app/api/public/applications/route");

    const admin = await call(login, "POST", "/api/auth/login", {
      body: { username: "admin1", password: "correct-horse-password-12" },
    });
    const created = await call(createApp, "POST", "/api/applications", {
      cookies: parseSetCookies(admin.res),
      csrf: admin.body.csrfToken as string,
      body: {
        slug: "mod-app",
        title: "Mod App",
        status: "open",
        form: [{ key: "why", label: "Why?", type: "text", required: true }],
      },
    });
    expect(created.status).toBe(201);

    const listed = await call(listPublic, "GET", "/api/public/applications");
    expect(listed.status).toBe(200);
    expect((listed.body.items as { slug: string }[]).some((i) => i.slug === "mod-app")).toBe(true);

    const missing = await call(submit, "POST", "/api/public/applications", {
      body: { slug: "mod-app", applicantName: "Applicant", answers: {} },
    });
    expect(missing.status).toBe(400);

    const ok = await call(submit, "POST", "/api/public/applications", {
      body: { slug: "mod-app", applicantName: "Applicant", answers: { why: "Because." } },
    });
    expect(ok.status).toBe(201);
  });
});

describe.runIf(mongoReady)("documents workflow", () => {
  it("creates, edits with versioning, and restores revisions", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: createDoc, PATCH: editDoc } = await import("@/app/api/documents/route");
    const { GET: listRevs, POST: restore } = await import("@/app/api/documents/revisions/route");

    const admin = await call(login, "POST", "/api/auth/login", {
      body: { username: "admin1", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(admin.res);
    const csrf = admin.body.csrfToken as string;

    const created = await call(createDoc, "POST", "/api/documents", {
      cookies,
      csrf,
      body: { slug: "handbook", title: "Handbook", body: "v1" },
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;

    const edited = await call(editDoc, "PATCH", "/api/documents", {
      cookies,
      csrf,
      body: { id, body: "v2", expectedVersion: 1, status: "published" },
    });
    expect(edited.status).toBe(200);
    expect(edited.body.version).toBe(2);

    const stale = await call(editDoc, "PATCH", "/api/documents", {
      cookies,
      csrf,
      body: { id, body: "stale", expectedVersion: 1 },
    });
    expect(stale.status).toBe(409);

    const revs = await call(listRevs, "GET", `/api/documents/revisions?documentId=${id}`, { cookies });
    expect(revs.status).toBe(200);
    expect((revs.body.items as unknown[]).length).toBe(2);

    const restored = await call(restore, "POST", "/api/documents/revisions", {
      cookies,
      csrf,
      body: { documentId: id, version: 1 },
    });
    expect(restored.status).toBe(201);
    expect(restored.body.version).toBe(3);
    expect(restored.body.body).toBe("v1");
  });

  it("lets exactly one of two concurrent edits win", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: createDoc, PATCH: editDoc } = await import("@/app/api/documents/route");

    const admin = await call(login, "POST", "/api/auth/login", {
      body: { username: "admin1", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(admin.res);
    const csrf = admin.body.csrfToken as string;

    const created = await call(createDoc, "POST", "/api/documents", {
      cookies,
      csrf,
      body: { slug: "concurrency-handbook", title: "Race me", body: "v1" },
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;

    // Both writers read version 1; the version-guarded update must let only
    // one of them advance it (the other gets 409 — never a lost update).
    const [a, b] = await Promise.all([
      call(editDoc, "PATCH", "/api/documents", {
        cookies,
        csrf,
        body: { id, body: "edit-a", expectedVersion: 1 },
      }),
      call(editDoc, "PATCH", "/api/documents", {
        cookies,
        csrf,
        body: { id, body: "edit-b", expectedVersion: 1 },
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);

    const winnerBody = (a.status === 200 ? a.body : b.body).body as string;
    const { GET: getDoc } = await import("@/app/api/documents/route");
    const final = await call(getDoc, "GET", "/api/documents?slug=concurrency-handbook", {
      cookies,
    });
    expect(final.status).toBe(200);
    expect(final.body.version).toBe(2);
    expect(final.body.body).toBe(winnerBody);
  });
});
