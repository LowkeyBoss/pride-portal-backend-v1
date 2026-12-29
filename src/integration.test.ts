/**
 * End-to-end API integration tests against a live MongoDB.
 * Exercises auth, authorization, CRUD, security controls, and media signing
 * through the real route handlers. See src/test-harness.ts for how the
 * database is provisioned (TEST_MONGODB_URI, mongodb-memory-server, or skip).
 */
import { afterAll, describe, expect, it } from "vitest";
import { call, parseSetCookies, randomPassword, seedAccount, startTestDatabase } from "@/test-harness";
import { rateLimit } from "@/lib/services";

const db = await startTestDatabase();
const mongoReady = db.ready;

afterAll(async () => {
  await db.stop();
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
    // Contract §3.8: a login 401 is remapped to `invalid_credentials`.
    expect(bad.body.code).toBe("invalid_credentials");

    const unknown = await call(POST, "POST", "/api/auth/login", {
      body: { username: "nobody-here", password: "correct-horse-password-12" },
    });
    expect(unknown.status).toBe(401);

    await seedAccount({ username: "suspended1", status: "suspended" });
    const suspended = await call(POST, "POST", "/api/auth/login", {
      body: { username: "suspended1", password: "correct-horse-password-12" },
    });
    // Disabled staff use the same 401 account-state contract as session checks.
    expect(suspended.status).toBe(401);
    expect(suspended.body.code).toBe("account_disabled");
    expect(suspended.res.headers.has("set-cookie")).toBe(false);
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
    const out = await call(logout, "POST", "/api/auth/logout", {
      cookies,
      csrf: logged.body.csrfToken as string,
    });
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

    // Admin cannot create an owner (ceiling). The body is otherwise complete, so
    // a 403 can only come from the rank ceiling and not from a validation error.
    const staffPayload = (over: Record<string, unknown>) => ({
      username: over.username,
      displayName: over.displayName ?? "Test Person",
      discordUsername: "arena.test.discord",
      discordId: "170000000000000001",
      pronouns: "they/them",
      timezone: "UTC",
      birthday: "01-01-2000",
      staffSince: "01-01-2026",
      tempPassword: randomPassword(),
      ...over,
    });
    const promote = await call(createStaff, "POST", "/api/staff", {
      cookies: adminCookies,
      csrf: adminCsrf,
      body: staffPayload({ username: "sneaky", role: "owner" }),
    });
    expect(promote.status, promote.text.slice(0, 200)).toBe(403);

    // Admin CAN create a junior mod.
    const created = await call(createStaff, "POST", "/api/staff", {
      cookies: adminCookies,
      csrf: adminCsrf,
      body: staffPayload({ username: "junior2", displayName: "J2", role: "junior_mod" }),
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

    // Forced-logout CSRF: a cross-site POST must be rejected… (the CSRF token is
    // supplied so that the disallowed ORIGIN is the only thing under test)
    const token = logged.body.csrfToken as string;
    const evil = await call(logout, "POST", "/api/auth/logout", {
      cookies,
      csrf: token,
      origin: "https://evil.example",
    });
    expect(evil.status).toBe(403);
    // …and the session must survive it.
    const still = await call(GET, "GET", "/api/auth/session", { cookies });
    expect(still.body.authenticated).toBe(true);

    // The real frontend origin (and clients with no Origin header) pass.
    const ok = await call(logout, "POST", "/api/auth/logout", {
      cookies,
      csrf: token,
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
      body: { name: "x", kind: "image", mediaUrl: "https://evil.example/x.jpg", fit: "cover", position: "50% 50%", effects: {} },
    });
    expect(evil.status).toBe(400);
    const good = await call(saveMedia, "POST", "/api/backgrounds", {
      cookies,
      csrf,
      body: {
        name: "ok",
        kind: "image",
        mediaUrl: "https://res.cloudinary.com/demo/image/upload/v1/x.jpg",
        fit: "cover",
        position: "50% 50%",
        effects: { dim: 0.4 },
      },
    });
    expect(good.status, good.text.slice(0, 200)).toBe(201);
    expect(Object.keys(good.body)).toEqual(["background"]);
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
    const asset = { kind: "image", size: 240_000, mime: "image/png" };
    const missing = await call(sign, "POST", "/api/media/sign", {
      cookies,
      csrf,
      body: asset,
    });
    expect(missing.status, missing.text.slice(0, 200)).toBe(503);
    expect(missing.body.code).toBe("media_storage_unavailable");

    process.env.CLOUDINARY_CLOUD_NAME = "demo";
    process.env.CLOUDINARY_API_KEY = "123";
    process.env.CLOUDINARY_API_SECRET = "secret";
    const granted = await call(sign, "POST", "/api/media/sign", {
      cookies,
      csrf,
      body: asset,
    });
    expect(granted.status).toBe(200);
    expect(String((granted.body as Record<string, unknown>).url)).toContain("api.cloudinary.com");
    const fields = granted.body.fields as Record<string, string>;
    expect(fields.folder).toBe("pridehaven/background");
    // Contract §5: every value in `fields` must be a string.
    for (const [key, value] of Object.entries(fields)) expect(typeof value, key).toBe("string");
    delete process.env.CLOUDINARY_CLOUD_NAME;
    delete process.env.CLOUDINARY_API_KEY;
    delete process.env.CLOUDINARY_API_SECRET;
  });
});

describe.runIf(mongoReady)("public applications", () => {
  it("publishes open applications and accepts submissions", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: createApp, PATCH: changeApp } = await import("@/app/api/applications/route");
    const { GET: listPublic, POST: submit } = await import("@/app/api/public/applications/route");

    const admin = await call(login, "POST", "/api/auth/login", {
      body: { username: "admin1", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(admin.res);
    const csrf = admin.body.csrfToken as string;

    // Closed by default: opening without an active published form is a 428.
    const tooEarly = await call(changeApp, "PATCH", "/api/applications", {
      cookies,
      csrf,
      body: { action: "settings", open: true },
    });
    expect(tooEarly.status, tooEarly.text.slice(0, 200)).toBe(428);

    const created = await call(createApp, "POST", "/api/applications", {
      cookies,
      csrf,
      body: {
        action: "create-form",
        versionLabel: "2026 Q4",
        title: "Mod App",
        description: "Tell us why.",
        questions: [{ id: "why", prompt: "Why?", type: "short_text", required: true }],
        settings: { introMessage: "Apply below.", confirmationMessage: "Thanks.", allowMultipleSubmissions: false },
      },
    });
    expect(created.status, created.text.slice(0, 300)).toBe(201);
    const formId = (created.body.forms as { id: string; status: string }[])[0].id;

    const published = await call(changeApp, "PATCH", "/api/applications", {
      cookies,
      csrf,
      body: { action: "publish", id: formId },
    });
    expect(published.status, published.text.slice(0, 200)).toBe(200);

    const activated = await call(changeApp, "PATCH", "/api/applications", {
      cookies,
      csrf,
      body: { action: "activate", id: formId },
    });
    expect(activated.status, activated.text.slice(0, 200)).toBe(200);

    const opened = await call(changeApp, "PATCH", "/api/applications", {
      cookies,
      csrf,
      body: { action: "settings", open: true, closedMessage: "Closed." },
    });
    expect(opened.status, opened.text.slice(0, 200)).toBe(200);

    const listed = await call(listPublic, "GET", "/api/public/applications");
    expect(listed.status).toBe(200);
    expect(Object.keys(listed.body).sort()).toEqual(["closedMessage", "form", "open", "opensAt"]);
    expect(listed.body.open).toBe(true);

    const missing = await call(submit, "POST", "/api/public/applications", {
      body: { applicantName: "Applicant", answers: {} },
    });
    expect(missing.status).toBe(400);

    const ok = await call(submit, "POST", "/api/public/applications", {
      body: {
        applicantName: "Applicant",
        applicantEmail: "applicant@example.invalid",
        answers: { why: "Because." },
      },
    });
    expect(ok.status, ok.text.slice(0, 200)).toBe(201);
    expect(ok.body.ok).toBe(true);
  });
});

describe.runIf(mongoReady)("documents workflow", () => {
  it("creates, saves with timestamp concurrency, publishes revisions, and restores by revision id", async () => {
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
      body: { type: "handbook", slug: "workflow-handbook", title: "Handbook", content: "v1" },
    });
    expect(created.status).toBe(201);
    expect(Object.keys(created.body)).toEqual(["document"]);
    const initial = created.body.document as Record<string, unknown>;
    const id = initial.id as string;

    const firstPublish = await call(editDoc, "PATCH", "/api/documents", {
      cookies, csrf, body: { id, action: "publish", changeSummary: "Initial publication" },
    });
    expect(firstPublish.status).toBe(200);
    const firstPublished = firstPublish.body.document as Record<string, unknown>;

    const edited = await call(editDoc, "PATCH", "/api/documents", {
      cookies, csrf,
      body: { id, action: "save", content: "v2", baseDocumentUpdatedAt: firstPublished.updatedAt },
    });
    expect(edited.status).toBe(200);
    const editedDocument = edited.body.document as Record<string, unknown>;
    expect(editedDocument).toMatchObject({ content: "v2", hasDraft: true });

    const stale = await call(editDoc, "PATCH", "/api/documents", {
      cookies, csrf,
      body: { id, action: "save", content: "stale", baseDocumentUpdatedAt: firstPublished.updatedAt },
    });
    expect(stale.status).toBe(409);

    const secondPublish = await call(editDoc, "PATCH", "/api/documents", {
      cookies, csrf, body: { id, action: "publish", changeSummary: "Updated publication" },
    });
    expect(secondPublish.status).toBe(200);
    const revisions = await call(listRevs, "GET", `/api/documents/revisions?documentId=${id}`, { cookies });
    expect(revisions.status).toBe(200);
    expect((revisions.body.revisions as Record<string, unknown>[]).map((revision) => revision.content)).toEqual(["v2", "v1"]);
    const revisionId = ((revisions.body.revisions as Record<string, unknown>[])[1]).id as string;

    const restored = await call(restore, "POST", "/api/documents/revisions", {
      cookies, csrf, body: { documentId: id, revisionId },
    });
    expect(restored.status).toBe(200);
    expect(Object.keys(restored.body)).toEqual(["document"]);
    expect((restored.body.document as Record<string, unknown>)).toMatchObject({ content: "v1", status: "published", hasDraft: false, version: 5 });
    const afterRestore = await call(listRevs, "GET", `/api/documents/revisions?documentId=${id}`, { cookies });
    expect((afterRestore.body.revisions as Record<string, unknown>[])[0]).toMatchObject({ kind: "restored", restoredFromVersion: 2 });
  });

  it("lets exactly one of two concurrent timestamp-guarded saves win", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const { POST: createDoc, PATCH: editDoc } = await import("@/app/api/documents/route");

    const admin = await call(login, "POST", "/api/auth/login", {
      body: { username: "admin1", password: "correct-horse-password-12" },
    });
    const cookies = parseSetCookies(admin.res);
    const csrf = admin.body.csrfToken as string;

    const created = await call(createDoc, "POST", "/api/documents", {
      cookies, csrf,
      body: { type: "handbook", slug: "concurrency-handbook", title: "Race me", content: "v1" },
    });
    expect(created.status).toBe(201);
    const initial = created.body.document as Record<string, unknown>;
    const id = initial.id as string;
    const baseDocumentUpdatedAt = initial.updatedAt as string;

    const [a, b] = await Promise.all([
      call(editDoc, "PATCH", "/api/documents", {
        cookies, csrf,
        body: { id, action: "save", content: "edit-a", baseDocumentUpdatedAt },
      }),
      call(editDoc, "PATCH", "/api/documents", {
        cookies, csrf,
        body: { id, action: "save", content: "edit-b", baseDocumentUpdatedAt },
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);

    const winnerBody = ((a.status === 200 ? a.body.document : b.body.document) as Record<string, unknown>).content;
    const { GET: getDoc } = await import("@/app/api/documents/route");
    const final = await call(getDoc, "GET", "/api/documents?type=handbook&scope=manage&slug=concurrency-handbook", { cookies });
    expect(final.status).toBe(200);
    expect((final.body.document as Record<string, unknown>)).toMatchObject({ version: 2, content: winnerBody });
  });
});
