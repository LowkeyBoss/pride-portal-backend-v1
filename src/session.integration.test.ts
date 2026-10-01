/**
 * Session, cookie and CSRF behaviour against a real MongoDB, through the real
 * route handlers. See src/test-harness.ts for how the database is provisioned
 * (TEST_MONGODB_URI, mongodb-memory-server, or skipped).
 *
 * Covers what a CROSS-SITE browser frontend depends on:
 *  - GET /api/auth/session returns the CSRF token, because the double-submit
 *    cookie lives on the API's domain and the SPA cannot read it itself;
 *  - "remember me" is honoured (browser-session cookies when off), including
 *    across renew and CSRF re-issue;
 *  - the token is only ever handed to the origin CORS allows.
 */
import { afterAll, describe, expect, it } from "vitest";
import { findById, updateById, type StaffSessionDoc } from "@/db";
import {
  authed,
  call,
  cookieAttributes,
  describeResult,
  FRONTEND,
  loginAs,
  parseSetCookies,
  PASSWORD,
  rawSetCookies,
  seedAccount,
  startTestDatabase,
} from "@/test-harness";

const db = await startTestDatabase();
afterAll(async () => {
  await db.stop();
});

const SESSION_URL = "/api/auth/session";
const EVIL = "https://evil.example";

async function sessionHandlers() {
  const { GET } = await import("@/app/api/auth/session/route");
  const { POST: renew } = await import("@/app/api/auth/session/renew/route");
  const { PUT: saveSettings } = await import("@/app/api/settings/route");
  const { POST: login } = await import("@/app/api/auth/login/route");
  return { GET, renew, saveSettings, login };
}

describe.runIf(db.ready)("GET /api/auth/session restores the CSRF token after a page reload", () => {
  it("echoes the CSRF cookie's value, re-issues nothing, and the token authorises a mutation", async () => {
    const { GET, saveSettings } = await sessionHandlers();
    await seedAccount({ username: "reload-a", rank: "moderator" });
    const s = await loginAs("reload-a");
    expect(s.status).toBe(200);

    const me = await call(GET, "GET", SESSION_URL, { cookies: s.cookies, origin: FRONTEND });
    expect(me.status, describeResult(me)).toBe(200);
    expect(me.body.authenticated).toBe(true);
    expect(me.body.csrfToken).toBe(s.csrf);
    expect(rawSetCookies(me.res)).toHaveLength(0);

    // CORS lets the frontend read it, and nothing may cache it.
    expect(me.res.headers.get("access-control-allow-origin")).toBe(FRONTEND);
    expect(me.res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(me.res.headers.get("cache-control")).toMatch(/no-store/);

    // The restored token is a real credential: a mutation with it succeeds ...
    const save = await call(saveSettings, "PUT", "/api/settings", {
      cookies: s.cookies,
      csrf: String(me.body.csrfToken),
      origin: FRONTEND,
      body: { language: "fr" },
    });
    expect(save.status, describeResult(save)).toBe(200);
    // ... and a guessed one does not.
    const guessed = await call(saveSettings, "PUT", "/api/settings", {
      cookies: s.cookies,
      csrf: "x".repeat(32),
      origin: FRONTEND,
      body: { language: "de" },
    });
    expect(guessed.status).toBe(403);
  });

  it("mints and sets a fresh CSRF cookie when the session cookie is present but the CSRF cookie is gone", async () => {
    const { GET, saveSettings } = await sessionHandlers();
    await seedAccount({ username: "reload-b", rank: "moderator" });
    const s = await loginAs("reload-b");

    const me = await call(GET, "GET", SESSION_URL, {
      cookies: { ph_session: s.cookies.ph_session },
      origin: FRONTEND,
    });
    expect(me.status).toBe(200);
    const token = String(me.body.csrfToken);
    expect(token).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(token).not.toBe(s.csrf);

    const raw = rawSetCookies(me.res);
    expect(raw).toHaveLength(1);
    const attrs = cookieAttributes(raw[0]);
    expect(attrs.name).toBe("ph_csrf");
    expect(attrs.value).toBe(token);
    expect(attrs.path).toBe("/");
    expect(attrs.httponly).toBeUndefined(); // the SPA must be able to read it
    expect(Number(attrs["max-age"])).toBeGreaterThan(0);
    expect(Number(attrs["max-age"])).toBeLessThanOrEqual(12 * 60 * 60);

    const save = await call(saveSettings, "PUT", "/api/settings", {
      cookies: { ph_session: s.cookies.ph_session, ph_csrf: token },
      csrf: token,
      origin: FRONTEND,
      body: { language: "es" },
    });
    expect(save.status, describeResult(save)).toBe(200);
  });

  it("never reflects a malformed CSRF cookie value; it is replaced by a well-formed token", async () => {
    const { GET } = await sessionHandlers();
    await seedAccount({ username: "reload-c", rank: "moderator" });
    const s = await loginAs("reload-c");
    const me = await call(GET, "GET", SESSION_URL, {
      cookies: { ph_session: s.cookies.ph_session, ph_csrf: "abc" },
    });
    expect(me.body.csrfToken).not.toBe("abc");
    expect(String(me.body.csrfToken)).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(parseSetCookies(me.res).ph_csrf).toBe(me.body.csrfToken);
  });

  it("Bearer clients get csrfToken: null and no cookie (CSRF does not apply without ambient credentials)", async () => {
    const { GET } = await sessionHandlers();
    await seedAccount({ username: "reload-d", rank: "moderator" });
    const s = await loginAs("reload-d");
    const me = await call(GET, "GET", SESSION_URL, { bearer: s.token });
    expect(me.status).toBe(200);
    expect(me.body.authenticated).toBe(true);
    expect(me.body.csrfToken).toBeNull();
    expect(rawSetCookies(me.res)).toHaveLength(0);
  });

  it("an unauthenticated probe is a 200 { authenticated:false } that issues nothing", async () => {
    const { GET } = await sessionHandlers();
    const anon = await call(GET, "GET", SESSION_URL, { origin: FRONTEND });
    expect(anon.status).toBe(200);
    expect(anon.body).toEqual({ authenticated: false, user: null });
    expect(rawSetCookies(anon.res)).toHaveLength(0);
    // A forged or expired session cookie is "logged out", not an error.
    const forged = await call(GET, "GET", SESSION_URL, { cookies: { ph_session: "forged.token" } });
    expect(forged.status).toBe(200);
    expect(forged.body).toEqual({ authenticated: false, user: null });
    expect(rawSetCookies(forged.res)).toHaveLength(0);
  });

  it("a foreign origin can neither read the token (no CORS headers) nor use it (mutation refused)", async () => {
    const { GET, saveSettings } = await sessionHandlers();
    await seedAccount({ username: "reload-e", rank: "moderator" });
    const s = await loginAs("reload-e");
    const read = await call(GET, "GET", SESSION_URL, { cookies: s.cookies, origin: EVIL });
    // The browser would withhold this response from the page: no ACAO at all.
    expect(read.res.headers.get("access-control-allow-origin")).toBeNull();
    expect(read.res.headers.get("access-control-allow-credentials")).toBeNull();
    expect(read.res.headers.get("vary")).toMatch(/Origin/i);
    // Even holding the right token, a mutation from the foreign origin is refused.
    const write = await call(saveSettings, "PUT", "/api/settings", {
      cookies: s.cookies,
      csrf: s.csrf,
      origin: EVIL,
      body: { language: "ru" },
    });
    expect(write.status).toBe(403);
  });
});

describe.runIf(db.ready)("remember me", () => {
  /** Every Set-Cookie line of a response, parsed. */
  const cookiesOf = (r: { res: Response }) => rawSetCookies(r.res).map(cookieAttributes);

  it("absent or true -> persistent cookies bounded by the 12h absolute lifetime", async () => {
    const { login } = await sessionHandlers();
    await seedAccount({ username: "remember-a" });
    for (const extra of [{}, { remember: true }]) {
      const r = await call(login, "POST", "/api/auth/login", {
        origin: FRONTEND,
        body: { username: "remember-a", password: PASSWORD, ...extra },
      });
      expect(r.status, describeResult(r)).toBe(200);
      const cookies = cookiesOf(r);
      expect(cookies.map((c) => c.name).sort()).toEqual(["ph_csrf", "ph_session"]);
      for (const c of cookies) {
        expect(Number(c["max-age"]), c.name as string).toBeGreaterThan(0);
        expect(Number(c["max-age"]), c.name as string).toBeLessThanOrEqual(12 * 60 * 60);
      }
    }
  });

  it("false -> browser-session cookies (no Max-Age / Expires) that keep HttpOnly on the session cookie", async () => {
    const { login } = await sessionHandlers();
    await seedAccount({ username: "remember-b" });
    const r = await call(login, "POST", "/api/auth/login", {
      origin: FRONTEND,
      body: { username: "remember-b", password: PASSWORD, remember: false },
    });
    expect(r.status, describeResult(r)).toBe(200);
    const cookies = cookiesOf(r);
    expect(cookies).toHaveLength(2);
    for (const c of cookies) {
      expect(c["max-age"], c.name as string).toBeUndefined();
      expect(c.expires, c.name as string).toBeUndefined();
      expect(c.path).toBe("/");
    }
    const session = cookies.find((c) => c.name === "ph_session")!;
    const csrf = cookies.find((c) => c.name === "ph_csrf")!;
    expect(session.httponly).toBe(true);
    expect(csrf.httponly).toBeUndefined();
    // The session is a normal, fully working session.
    const { GET } = await sessionHandlers();
    const me = await call(GET, "GET", SESSION_URL, { cookies: parseSetCookies(r.res) });
    expect(me.body.authenticated).toBe(true);
  });

  it("a non-boolean `remember` is a 400 and does not consume a login attempt", async () => {
    const { login } = await sessionHandlers();
    await seedAccount({ username: "remember-c" });
    for (const bad of ["yes", 1, {}, []]) {
      const r = await call(login, "POST", "/api/auth/login", {
        body: { username: "remember-c", password: PASSWORD, remember: bad },
      });
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.code).toBe("bad_request");
    }
    const ok = await call(login, "POST", "/api/auth/login", {
      body: { username: "remember-c", password: PASSWORD },
    });
    expect(ok.status).toBe(200);
  });

  it("renew keeps a non-remembered session a browser-session cookie, and a remembered one bounded", async () => {
    const { login, renew } = await sessionHandlers();
    await seedAccount({ username: "remember-d" });
    await seedAccount({ username: "remember-e" });

    const off = await call(login, "POST", "/api/auth/login", {
      body: { username: "remember-d", password: PASSWORD, remember: false },
    });
    const offJar = parseSetCookies(off.res);
    const renewedOff = await call(renew, "POST", "/api/auth/session/renew", {
      cookies: offJar,
      csrf: String(off.body.csrfToken),
      origin: FRONTEND,
    });
    expect(renewedOff.status, describeResult(renewedOff)).toBe(200);
    expect(typeof renewedOff.body.csrfToken).toBe("string");
    const offCookies = cookiesOf(renewedOff);
    expect(offCookies.map((c) => c.name).sort()).toEqual(["ph_csrf", "ph_session"]);
    for (const c of offCookies) expect(c["max-age"], c.name as string).toBeUndefined();

    const on = await call(login, "POST", "/api/auth/login", {
      body: { username: "remember-e", password: PASSWORD, remember: true },
    });
    const renewedOn = await call(renew, "POST", "/api/auth/session/renew", {
      cookies: parseSetCookies(on.res),
      csrf: String(on.body.csrfToken),
      origin: FRONTEND,
    });
    expect(renewedOn.status).toBe(200);
    for (const c of cookiesOf(renewedOn)) {
      expect(Number(c["max-age"]), c.name as string).toBeGreaterThan(0);
      // Renewal never extends past the original 12h absolute lifetime.
      expect(Number(c["max-age"]), c.name as string).toBeLessThanOrEqual(12 * 60 * 60);
    }
  });

  it("a re-issued CSRF cookie on a non-remembered session is also a browser-session cookie", async () => {
    const { login, GET } = await sessionHandlers();
    await seedAccount({ username: "remember-f" });
    const off = await call(login, "POST", "/api/auth/login", {
      body: { username: "remember-f", password: PASSWORD, remember: false },
    });
    const me = await call(GET, "GET", SESSION_URL, {
      cookies: { ph_session: parseSetCookies(off.res).ph_session },
    });
    const raw = rawSetCookies(me.res);
    expect(raw).toHaveLength(1);
    expect(cookieAttributes(raw[0])["max-age"]).toBeUndefined();
  });

  it("logout expires both cookies and the session cannot be replayed", async () => {
    const { GET } = await sessionHandlers();
    const { POST: logout } = await import("@/app/api/auth/logout/route");
    await seedAccount({ username: "remember-g" });
    const s = await loginAs("remember-g");
    const out = await call(logout, "POST", "/api/auth/logout", authed(s, { origin: FRONTEND }));
    expect(out.status, describeResult(out)).toBe(200);
    for (const c of rawSetCookies(out.res).map(cookieAttributes)) {
      expect(c["max-age"], c.name as string).toBe("0");
    }
    const replay = await call(GET, "GET", SESSION_URL, { cookies: s.cookies });
    expect(replay.body).toEqual({ authenticated: false, user: null });
  });
});

describe.runIf(db.ready)("server-side session limits (the cookie alone is never enough)", () => {
  /** The session id lives in the signed token payload. */
  const sessionIdOf = (token: string) =>
    (JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")) as { sid: string }).sid;
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

  async function signedIn(username: string) {
    const account = await seedAccount({ username, rank: "moderator" });
    const s = await loginAs(username);
    expect(s.status).toBe(200);
    return { account, s, sid: sessionIdOf(s.token) };
  }
  const probe = async (s: { cookies: Record<string, string>; token: string }, via: "cookie" | "bearer" = "cookie") => {
    const { GET } = await import("@/app/api/staff/route");
    return call(GET, "GET", "/api/staff", via === "cookie" ? { cookies: s.cookies } : { bearer: s.token });
  };

  it("an idle session (> 45 min without a request) is refused; activity keeps it alive", async () => {
    const { s, sid } = await signedIn("limits-idle");
    expect((await probe(s)).status).toBe(200);

    await updateById("staffSessions", sid, { lastSeenAt: minutesAgo(40) });
    expect((await probe(s)).status).toBe(200); // 40 min: still inside the window ...
    const touched = await findById<StaffSessionDoc>("staffSessions", sid);
    expect(Date.now() - new Date(touched!.lastSeenAt).getTime()).toBeLessThan(60_000); // ... and the request refreshed it

    await updateById("staffSessions", sid, { lastSeenAt: minutesAgo(46) });
    const idle = await probe(s);
    expect(idle.status).toBe(401);
    expect(idle.body.code).toBe("unauthorized");
    expect((await probe(s, "bearer")).status).toBe(401);
    const { GET } = await import("@/app/api/auth/session/route");
    expect((await call(GET, "GET", SESSION_URL, { cookies: s.cookies })).body.authenticated).toBe(false);
  });

  it("a session past its 12 h absolute lifetime is refused no matter how recently it was used", async () => {
    const { s, sid } = await signedIn("limits-absolute");
    await updateById("staffSessions", sid, { absoluteExpiresAt: new Date(Date.now() - 1_000), lastSeenAt: new Date() });
    expect((await probe(s)).status).toBe(401);
  });

  it("renew never extends the absolute lifetime", async () => {
    const { renew } = await sessionHandlers();
    const { s, sid } = await signedIn("limits-renew");
    const before = await findById<StaffSessionDoc>("staffSessions", sid);
    const r = await call(renew, "POST", "/api/auth/session/renew", authed(s, { origin: FRONTEND }));
    expect(r.status, describeResult(r)).toBe(200);
    const after = await findById<StaffSessionDoc>("staffSessions", sid);
    expect(new Date(after!.absoluteExpiresAt).getTime()).toBe(new Date(before!.absoluteExpiresAt).getTime());
    // 12 h absolute lifetime, set at login.
    const lifetime = new Date(before!.absoluteExpiresAt).getTime() - new Date(before!.createdAt).getTime();
    expect(lifetime).toBe(12 * 60 * 60 * 1000);
  });

  it("a revoked session, a bumped token version and an archived account are all refused immediately", async () => {
    const revoked = await signedIn("limits-revoked");
    await updateById("staffSessions", revoked.sid, { revokedAt: new Date() });
    expect((await probe(revoked.s)).status).toBe(401);

    const bumped = await signedIn("limits-version");
    await updateById("staffAccounts", bumped.account.id, { tokenVersion: bumped.account.tokenVersion + 1 });
    expect((await probe(bumped.s)).status).toBe(401);
    expect((await probe(bumped.s, "bearer")).status).toBe(401);

    const archived = await signedIn("limits-archived");
    await updateById("staffAccounts", archived.account.id, { archivedAt: new Date() });
    expect((await probe(archived.s)).status).toBe(401);
    // ... and an archived account cannot log in again either (indistinguishable from "unknown").
    const relogin = await loginAs("limits-archived");
    expect(relogin.status).toBe(401);
  });

  it("a tampered or truncated session token is refused (HMAC), as is a token for a session that never existed", async () => {
    const { s } = await signedIn("limits-tamper");
    const [body, sig] = s.token.split(".");
    const flip = (str: string) => str.slice(0, -1) + (str.endsWith("A") ? "B" : "A");
    for (const forged of [`${body}.${flip(sig)}`, `${flip(body)}.${sig}`, body, `${sig}.${body}`, "", "not-a-token"]) {
      const viaCookie = await probe({ cookies: { ph_session: forged }, token: forged });
      expect(viaCookie.status, forged.slice(0, 20)).toBe(401);
      const viaBearer = await probe({ cookies: {}, token: forged }, "bearer");
      expect(viaBearer.status, forged.slice(0, 20)).toBe(401);
    }
  });
});
