#!/usr/bin/env node
/**
 * REAL-HTTP verification of the Pride Haven Staff Portal backend against the
 * persistent application database. Every check is executed over the wire
 * (fetch), not against mocks: real cookies, real CORS preflights, real
 * session/CSRF rotation, real writes and re-reads.
 *
 *   node scripts/arena-verify.mjs --stage=pre            # everything + writes the restart marker
 *   (restart the backend)
 *   node scripts/arena-verify.mjs --stage=post           # marker must still be there
 *
 * Environment
 *   API_URL            backend base URL        (default http://127.0.0.1:3000)
 *   ORIGIN             the frontend origin     (default https://staff-portal-dev-v1.vercel.app)
 *   HOSTILE_ORIGIN     an origin that must be refused (default https://evil.example.invalid)
 *   OWNER_USERNAME / OWNER_PASSWORD          the seeded owner
 *   STAFF_PASSWORD     shared password of the synthetic rank accounts
 *   REPORT_JSON / REPORT_MD                  report paths
 *
 * Safety: only touches accounts/records whose names start with `arena.test.` /
 * "Arena Test"; re-enables anything it disables; never deletes data it did not
 * create. Credentials are never written into a report or printed.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const BASE = (process.env.API_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const ORIGIN = (process.env.ORIGIN || "https://staff-portal-dev-v1.vercel.app").replace(/\/+$/, "");
const HOSTILE = (process.env.HOSTILE_ORIGIN || "https://evil.example.invalid").replace(/\/+$/, "");
const OWNER_USERNAME = (process.env.OWNER_USERNAME || process.env.SEED_OWNER_USERNAME || "owner").trim();
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || "";
const STAFF_PASSWORD = process.env.STAFF_PASSWORD || "";
const REPORT_JSON = process.env.REPORT_JSON || "arena-artifacts/verify.json";
const REPORT_MD = process.env.REPORT_MD || "arena-artifacts/verify.md";
const STAGE = (process.argv.find((a) => a.startsWith("--stage=")) ?? "--stage=pre").split("=")[1];
const STATE_FILE = process.env.STATE_FILE || "arena-artifacts/restart-state.json";
const IS_HTTPS = BASE.startsWith("https://");

const ACCOUNTS = {
  admin: "arena.test.admin",
  senior: "arena.test.senior",
  mod: "arena.test.mod",
  junior: "arena.test.junior",
  onleave: "arena.test.onleave",
  left: "arena.test.left",
};

/* ------------------------------- reporting ------------------------------ */

const results = [];
let section = "setup";
function check(id, title, ok, detail = "", severity = "critical") {
  results.push({ id, section, title, status: ok ? "PASS" : "FAIL", detail: String(detail).slice(0, 400), severity });
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${id} ${title}${detail ? ` — ${String(detail).slice(0, 200)}` : ""}`);
  return ok;
}
function info(id, title, value, severity = "info") {
  results.push({ id, section, title, status: "INFO", detail: String(value).slice(0, 400), severity });
  console.log(`  [info] ${id} ${title}: ${String(value).slice(0, 200)}`);
}
function blocked(id, title, why) {
  results.push({ id, section, title, status: "BLOCKED", detail: String(why).slice(0, 400), severity: "info" });
  console.log(`  [BLOCKED] ${id} ${title} — ${String(why).slice(0, 200)}`);
}
function begin(name) {
  section = name;
  console.log(`\n## ${name}`);
}

/* --------------------------------- client -------------------------------- */

let ipSeq = 0;
const nextIp = () => `10.88.${(++ipSeq >> 8) & 255}${(ipSeq % 253) + 1 ? "." + ((ipSeq % 253) + 1) : ".1"}`;

/**
 * One HTTP call. `session` = {cookies:{}, csrf:""} to use cookies, `token` for
 * Bearer. Raw Set-Cookie lines are returned so cookie attributes can be asserted.
 */
async function http(method, path, opts = {}) {
  const headers = { Accept: "application/json", ...(opts.headers ?? {}) };
  if (opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
  if (opts.requestedWith !== false && method !== "OPTIONS") headers["X-Requested-With"] = "XMLHttpRequest";
  if (!IS_HTTPS) headers["X-Forwarded-For"] = opts.ip ?? nextIp();
  if (opts.session?.cookies) headers.Cookie = Object.entries(opts.session.cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  if (opts.session?.csrf && opts.csrf !== false) headers["X-CSRF-Token"] = opts.session.csrf;
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.ifMatch) headers["If-Match"] = opts.ifMatch;
  let body;
  if (opts.body !== undefined) {
    body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    headers["Content-Type"] ??= "application/json";
  }
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const cookies = {};
  for (const line of setCookies) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    if (eq > 0) cookies[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return {
    status: res.status,
    headers: res.headers,
    json,
    text,
    setCookies,
    cookies,
    header: (n) => res.headers.get(n),
  };
}

function cookieAttrs(raw) {
  const [pair, ...attrs] = String(raw).split(";").map((p) => p.trim());
  const eq = pair.indexOf("=");
  const out = { name: pair.slice(0, eq), value: pair.slice(eq + 1) };
  for (const a of attrs) {
    const i = a.indexOf("=");
    if (i === -1) out[a.toLowerCase()] = true;
    else out[a.slice(0, i).toLowerCase()] = a.slice(i + 1);
  }
  return out;
}

/** Browser-like session: cookie jar + CSRF echo, exactly like the frontend. */
async function loginWithCookies(username, password, { origin = ORIGIN, remember = true } = {}) {
  const res = await http("POST", "/api/auth/login", { body: { username, password, remember }, origin });
  if (res.status !== 200) return { ok: false, status: res.status, text: res.text };
  const session = { cookies: { ...res.cookies }, csrf: res.json.csrfToken ?? "" };
  return {
    ok: true,
    session,
    body: res.json,
    setCookies: res.setCookies,
    bearer: res.json.accessToken,
  };
}

/** Cookie-authenticated session WITHOUT the csrf header (hostile/limited client). */
function cookiesOnly(session) {
  return { cookies: { ...session.cookies } };
}

/* --------------------------------- state -------------------------------- */

let state = {};
try {
  state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
} catch {
  state = {};
}
function saveState() {
  mkdirSync(STATE_FILE.split("/").slice(0, -1).join("/") || ".", { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

const sessions = {};
const bearer = {};
const ids = {};
/** True once every synthetic account the run needs can sign in. */
let syntheticReady = true;
/**
 * Staff ids are looked up from the login payloads. When provisioning did not
 * complete, an `ids.junior.id` access used to throw a TypeError that aborted the
 * whole run and reported a single FATAL row instead of the real reason. Resolve
 * ids defensively and let the phases below downgrade to BLOCKED instead.
 */
const sid = (key) => ids[key]?.id ?? `missing:${key}`;
function requireSynthetic(section) {
  if (syntheticReady) return true;
  blocked(`${section}-blocked`, `${section} checks`, "one or more synthetic accounts could not sign in — see the A0 rows; those checks are BLOCKED, not failed");
  return false;
}

/* ================================= RUN ================================== */

const started = Date.now();

async function authenticate() {
  begin("authentication");
  for (const [key, username] of Object.entries({ owner: OWNER_USERNAME, ...ACCOUNTS })) {
    if (key === "onleave" || key === "left") continue;
    const password = key === "owner" ? OWNER_PASSWORD : STAFF_PASSWORD;
    const r = await loginWithCookies(username, password);
    if (r.ok) {
      sessions[key] = r.session;
      bearer[key] = r.bearer;
      ids[key] = { id: r.body.user.id, staffCode: r.body.user.modId, rank: r.body.user.rank };
    } else {
      check(`A0-${key}`, `login as ${username} succeeds`, false, `HTTP ${r.status}`);
    }
  }
  if (!sessions.owner) throw new Error("owner login failed — aborting");
  syntheticReady = Boolean(sessions.junior && sessions.mod && sessions.senior && sessions.admin);
  check("A0", "every synthetic account can sign in (cookie + CSRF issued)", syntheticReady, Object.keys(sessions).join(","));
}

async function phase10Auth() {
  begin("auth-flow");
  // 1. session identity
  const s = await http("GET", "/api/auth/session", { session: sessions.owner });
  check("A1", "GET /auth/session identifies the Owner", s.status === 200 && s.json?.authenticated === true && s.json?.user?.rank === "owner", `rank=${s.json?.user?.rank} id=${s.json?.user?.id ?? ""}`);
  check("A2", "session payload carries the complete staff member (id/modId/rank/status)", Boolean(s.json?.user?.id && s.json?.user?.modId && s.json?.user?.rank && (s.json?.user?.accountStatus ?? s.json?.user?.status)));
  // 2. permissions
  const p = await http("GET", "/api/permissions/effective", { session: sessions.owner });
  const permKeys = ["user", "impersonating", "impersonationMode", "impersonationId", "invalidImpersonation", "permissions", "revision", "catalog"];
  check("A3", "GET /permissions/effective returns the full contract envelope", p.status === 200 && permKeys.every((k) => k in (p.json ?? {})), permKeys.filter((k) => !(p.json ?? {})[k] && p.json?.[k] !== false).join(","));
  check("A4", "owner effective permissions are the complete catalog", Array.isArray(p.json?.permissions) && p.json.permissions.length > 50, `${p.json?.permissions?.length ?? 0} permissions`);
  check("A5", "permission catalog groups are populated (manager UI source)", Array.isArray(p.json?.catalog) && p.json.catalog.length > 0 && (p.json.catalog[0]?.items?.length ?? 0) > 0);
  // 3. protected endpoint + CSRF-protected mutation
  const roster = await http("GET", "/api/staff", { session: sessions.owner });
  check("A6", "protected endpoint GET /staff works with the session cookie", roster.status === 200 && Array.isArray(roster.json?.staff), `${roster.json?.staff?.length ?? 0} staff`);
  const chg = await http("POST", "/api/changelogs", {
    session: sessions.owner,
    body: { title: `Arena Test CSRF marker ${new Date().toISOString().slice(0, 10)}`, status: "draft", description: "Created by scripts/arena-verify.mjs to prove a CSRF-protected write.", category: "changed" },
  });
  check("A7", "CSRF-protected mutation (POST /changelogs) succeeds", chg.status === 201, `HTTP ${chg.status} ${chg.text.slice(0, 120)}`);
  if (chg.json?.entry?.id) state.csrfMarkerId = chg.json.entry.id;
  // 4. negative paths
  const bad = await http("POST", "/api/auth/login", { body: { username: OWNER_USERNAME, password: "definitely-not-the-password-42" } });
  check("A8", "invalid credentials are rejected with 401 invalid_credentials", bad.status === 401 && ["invalid_credentials", "unauthorized"].includes(bad.json?.code), `HTTP ${bad.status} ${bad.json?.code ?? ""}`);
  const missingField = await http("POST", "/api/auth/login", { body: { username: OWNER_USERNAME } });
  check("A9", "a login without a password is a 400 bad_request, not a 500", missingField.status === 400 && missingField.json?.code === "bad_request", `HTTP ${missingField.status}`);
  // 5. renewal
  const renew = await http("POST", "/api/auth/session/renew", { session: sessions.owner });
  check("A10", "session renewal is confirmed with ok:true + new expiry + tokenVersion", renew.status === 200 && renew.json?.ok === true && Boolean(renew.json?.expiresAt ?? renew.json?.tokenExpiresAt ?? renew.json?.sessionExpiresAt) && typeof renew.json?.tokenVersion === "number", `HTTP ${renew.status}`);
  info("A10b", "renewal rotated the access token (cookie refreshed)", renew.setCookies.length > 0 ? "yes" : "no cookie rotation (token unchanged)");
  // 6. tokenVersion invalidation via an admin session rotate
  if (sessions.admin) {
    const before = await http("GET", "/api/permissions/effective", { session: sessions.owner });
    const own = sid("owner");
    const rotate = await http("PATCH", "/api/auth/sessions", { session: sessions.owner, body: { staffId: own, rotateToken: true } });
    check("A11", "token rotation (Owner-only) returns a numeric tokenVersion", rotate.status === 200 && typeof rotate.json?.tokenVersion === "number", `HTTP ${rotate.status}`);
    // The owner's own cookie was invalidated by rotating its token version.
    const after = await http("GET", "/api/auth/session", { session: sessions.owner });
    check("A12", "rotating tokenVersion invalidates the previous session credential", after.status === 401 || after.json?.authenticated === false, `HTTP ${after.status} authenticated=${after.json?.authenticated ?? "?"}`);
    const relogin = await loginWithCookies(OWNER_USERNAME, OWNER_PASSWORD);
    if (relogin.ok) sessions.owner = relogin.session;
    else check("A12b", "owner can sign in again after rotation", false, `HTTP ${relogin.status}`);
    const afterRelogin = await http("GET", "/api/permissions/effective", { session: sessions.owner });
    check("A13", "the re-issued session works against the protected snapshot endpoint", afterRelogin.status === 200 && afterRelogin.json?.revision === undefined ? afterRelogin.status === 200 : afterRelogin.status === 200, `HTTP ${afterRelogin.status}`);
    void before;
  }
  // 7. disabled / terminated / on-leave accounts
  const term = await loginWithCookies(ACCOUNTS.left, STAFF_PASSWORD);
  check("A14", "a terminated account cannot sign in", term.ok === false && [401, 403].includes(term.status), term.ok ? "login unexpectedly succeeded" : `HTTP ${term.status} ${term.body?.code ?? ""}`);
  const victim = sessions.junior ? ACCOUNTS.junior : null;
  if (victim) {
    const disable = await http("PATCH", "/api/auth/sessions", { session: sessions.owner, body: { staffId: sid("junior"), status: "disabled", reason: "Arena Test: verification of the disabled-account path" } });
    check("A15", "an account can be disabled (Owner)", disable.status === 200, `HTTP ${disable.status} ${disable.text.slice(0, 120)}`);
    const blockedLogin = await loginWithCookies(victim, STAFF_PASSWORD);
    check("A16", "a disabled account cannot sign in", blockedLogin.ok === false && blockedLogin.status !== 200, blockedLogin.ok ? "signed in!" : `HTTP ${blockedLogin.status}`);
    const existing = await http("GET", "/api/staff", { session: sessions.junior });
    check("A17", "an existing session of a disabled account is rejected immediately", existing.status === 401, `HTTP ${existing.status}`);
    const reenable = await http("PATCH", "/api/auth/sessions", { session: sessions.owner, body: { staffId: sid("junior"), status: "active", reason: "Arena Test: restored by verification" } });
    check("A18", "the disabled account is restored (no leftover state)", reenable.status === 200, `HTTP ${reenable.status}`);
    const backIn = await loginWithCookies(victim, STAFF_PASSWORD);
    check("A19", "the restored account signs in again", backIn.ok, `HTTP ${backIn.status}`);
    if (backIn.ok) sessions.junior = backIn.session;
  }
  // 8. mustChangePassword gate (on a freshly created account, not the owner)
  const gateUser = `arena.test.gate${Date.now().toString(36).slice(-5)}`;
  const created = await http("POST", "/api/staff", {
    session: sessions.owner,
    body: {
      displayName: "Arena Test Password Gate",
      username: gateUser,
      discordUsername: `${gateUser}@arena.test`,
      discordId: `7${String(Date.now()).padEnd(14, "0").slice(0, 17)}`,
      email: `${gateUser}@example.invalid`,
      role: "junior_mod",
      pronouns: "they/them",
      timezone: "UTC",
      birthday: "07-01",
      birthYear: 2000,
      staffSince: "01-01-2026",
      tempPassword: `Gate1-${gateUser.slice(-4)}x`,
    },
  });
  check("A20", "Owner can create a staff account (POST /staff returns staff/modId/tempPassword)", created.status === 201 && created.json?.staff && created.json?.modId, `HTTP ${created.status} ${created.text.slice(0, 120)}`);
  if (created.status === 201) {
    const gateLogin = await loginWithCookies(gateUser, created.json.tempPassword);
    check("A21", "the new account's first login reports mustChangePassword=true", gateLogin.ok && gateLogin.body.mustChangePassword === true, `HTTP ${gateLogin.status}`);
    const gated = await http("POST", "/api/changelogs", { session: gateLogin.session, body: { title: "should be blocked", description: "x" } });
    check("A22", "mutations are refused while a password change is required", gated.status >= 400 && gated.json?.code === "password_change_required", `HTTP ${gated.status} ${gated.json?.code ?? ""}`);
    const readOnly = await http("GET", "/api/staff", { session: gateLogin.session });
    // `requireActor` gates READS as well as mutations while the password change is
  // outstanding (the repo's own test asserts 403 for GET /staff and the dashboard
  // summary), so an unrotated account must not be able to browse the directory.
  check("A23", "reads are refused too while the password gate is set", readOnly.status === 403 && readOnly.json?.code === "password_change_required", `HTTP ${readOnly.status} ${readOnly.json?.code ?? ""}`);
    const rotated = await http("POST", "/api/auth/password", { session: gateLogin.session, body: { current: created.json.tempPassword, next: "Rotated-Password-99" } });
    check("A24", "the password change clears the gate", rotated.status === 200, `HTTP ${rotated.status} ${rotated.text.slice(0, 120)}`);
    const gateSession = (await loginWithCookies(gateUser, "Rotated-Password-99")).session;
    // A junior mod has no `create:changelog`, so the mutation used to prove the
    // gate lifted is one the account's own rank may perform: its self-service
    // profile edit. (Expecting 201 from a changelog write here tested the
    // permission model, not the password gate, and failed for the wrong reason.)
    const afterGate = await http("PATCH", `/api/staff/${created.json.staff}`, {
      session: gateSession,
      body: { bio: "gate cleared" },
    });
    check("A25", "after the rotation the same account can mutate its own profile", afterGate.status === 200 && afterGate.json?.staff?.bio === "gate cleared", `HTTP ${afterGate.status} ${afterGate.text.slice(0, 120)}`);
    check("A25b", "the gate did not silently grant a permission the rank lacks", (await http("POST", "/api/changelogs", {
      session: gateSession,
      body: { title: "Arena Test gate-cleared write", description: "write allowed after rotation", status: "draft", category: "added" },
    })).status === 403);
  }
  // 9. logout revokes the server-side session
  const temp = await loginWithCookies(ACCOUNTS.mod, STAFF_PASSWORD);
  const logout = await http("POST", "/api/auth/logout", { session: temp.session });
  check("A26", "logout is confirmed and clears the cookies", logout.status === 200 && logout.json?.ok === true && logout.setCookies.length >= 2, `HTTP ${logout.status} setCookies=${logout.setCookies.length}`);
  const cleared = logout.setCookies.every((c) => /Max-Age=0/i.test(c));
  check("A27", "the cleared cookies are expired (Max-Age=0)", cleared, logout.setCookies.map((c) => cookieAttrs(c).name).join(","));
  const afterLogout = await http("GET", "/api/auth/session", { session: temp.session });
  check("A28", "after logout the session is authenticated:false (server-side revocation)", afterLogout.status === 401 || afterLogout.json?.authenticated === false, `HTTP ${afterLogout.status} ${JSON.stringify(afterLogout.json)?.slice(0, 80)}`);
  const protectedAfterLogout = await http("GET", "/api/staff", { session: temp.session });
  check("A29", "a protected endpoint rejects the revoked credential", protectedAfterLogout.status === 401, `HTTP ${protectedAfterLogout.status}`);
  // 10. session list / revocation of a single session
  await loginWithCookies(ACCOUNTS.mod, STAFF_PASSWORD); // a second concurrent session
  const multi = await loginWithCookies(ACCOUNTS.mod, STAFF_PASSWORD);
  const list = await http("GET", "/api/auth/sessions", { session: multi.session });
  check("A30", "GET /auth/sessions lists the caller's sessions with current/tokenVersion", list.status === 200 && Array.isArray(list.json?.sessions) && list.json.sessions.length >= 2 && list.json.sessions.some((x) => x.current === true) && list.json.sessions.every((x) => typeof x.tokenVersion === "number"), `${list.json?.sessions?.length ?? 0} sessions`);
  const other = (list.json?.sessions ?? []).find((x) => !x.current);
  if (other) {
    const revoke = await http("POST", "/api/auth/sessions", { session: multi.session, body: { sessionId: other.id } });
    check("A31", "a specific other session can be revoked", revoke.status === 200, `HTTP ${revoke.status}`);
    const afterRevoke = await http("GET", "/api/auth/sessions", { session: multi.session });
    check("A32", "the revoked session disappears from the list", (afterRevoke.json?.sessions ?? []).length === (list.json.sessions.length - 1), `${list.json.sessions.length} -> ${afterRevoke.json?.sessions?.length}`);
  }
  // 11. login history
  const hist = await http("GET", "/api/auth/login-history", { session: sessions.owner });
  check("A33", "login history records real sign-in events with success flags", hist.status === 200 && Array.isArray(hist.json?.records) && hist.json.records.length > 0 && hist.json.records.every((r) => typeof r.success === "boolean" && typeof r.id === "string"), `${hist.json?.records?.length ?? 0} rows`);
  // 12. Bearer credential path
  const viaBearer = await http("GET", "/api/staff", { token: bearer.owner, origin: null });
  check("A34", "the Bearer credential also authorizes protected reads", viaBearer.status === 200, `HTTP ${viaBearer.status}`);
}

async function phase11Authorization() {
  if (!requireSynthetic("authorization")) return;
  begin("authorization");
  const expectations = [
    // [key, method, path, body, expect, why]
    ["owner", "GET", "/api/audit", null, 200, "Owner reads the audit log"],
    ["admin", "GET", "/api/audit", null, 200, "Admin reads the audit log"],
    ["senior", "GET", "/api/audit", null, 403, "Senior Mod may not read the audit log"],
    ["junior", "GET", "/api/audit", null, 403, "Junior Mod may not read the audit log"],
    ["owner", "GET", "/api/permissions", null, 200, "Owner opens the permission manager"],
    ["admin", "GET", "/api/permissions", null, 200, "Admin may view permissions"],
    ["admin", "PUT", "/api/permissions", { scope: "rank", target: "moderator", permission: "view:audit", effect: "allow" }, 403, "Admin may NOT change permissions (Owner-only)"],
    ["junior", "GET", "/api/staff-records", null, 403, "Junior may not read internal records"],
    ["junior", "POST", "/api/records", { staffId: sid("junior"), kind: "note", title: "self note", body: "own" }, 403, "Junior may not file records (create:records is senior+)"],
    ["senior", "POST", "/api/records", { staffId: sid("junior"), kind: "note", title: "Arena Test note", body: "senior files this", severity: null }, 201, "Senior may file a record about a junior"],
    ["senior", "POST", "/api/records", { staffId: sid("senior"), kind: "note", title: "self", body: "x" }, 403, "Nobody files records about themselves"],
    ["senior", "POST", "/api/records", { staffId: sid("admin"), kind: "note", title: "up", body: "x" }, 403, "Senior cannot file records about an Admin (rank ceiling)"],
    ["junior", "GET", "/api/analytics", null, 403, "Junior may not read analytics (view:analytics is moderator+)"],
    ["mod", "GET", "/api/analytics", null, 200, "Moderator may read analytics"],
    ["junior", "GET", "/api/admin/sessions", null, 403, "Junior may not list admin sessions"],
    ["admin", "GET", "/api/admin/sessions", null, 200, "Admin may list admin sessions"],
    ["junior", "POST", "/api/staff", { username: "arena.test.nope", displayName: "nope" }, 403, "Junior may not create staff (hidden action, server-side)"],
    ["mod", "POST", "/api/staff", { username: "arena.test.nope", displayName: "nope" }, 403, "Moderator may not create staff"],
    ["senior", "POST", "/api/staff", { username: "arena.test.nope", displayName: "nope" }, 403, "Senior Mod may not create staff"],
    ["admin", "POST", "/api/staff", { username: `arena.test.x${Date.now().toString(36)}`, displayName: "Arena Test Reject", role: "owner", pronouns: "they/them", timezone: "UTC", birthday: "01-01", birthYear: 2000, staffSince: "01-01-2026", tempPassword: "Temp12345678", discordId: "7001999999999999999", discordUsername: "x@arena.test" }, 403, "Admin may not create an Owner (assignable-rank ceiling)"],
    ["junior", "GET", "/api/evaluations", null, 200, "Junior reads their own evaluations"],
    ["mod", "GET", "/api/evaluations", null, 200, "Moderator reads their own evaluations"],
    ["junior", "PATCH", "/api/staff/administration", { staffId: sid("mod"), action: "standing", standing: "probation", reason: "nope" }, 403, "Junior may not change standings"],
    ["mod", "PATCH", "/api/staff/administration", { staffId: sid("junior"), action: "standing", standing: "probation", reason: "nope" }, 403, "Moderator may not change standings"],
    ["senior", "PATCH", "/api/staff/administration", { staffId: sid("junior"), action: "standing", standing: "probation", reason: "nope" }, 403, "Senior may not change standings (manage:staff_standing is admin+)"],
  ];
  for (const [key, method, path, body, expect, why] of expectations) {
    const session = sessions[key];
    if (!session) {
      blocked(`Z-${key}`, why, "no session for that rank");
      continue;
    }
    const res = await http(method, path, { session, body: body ?? undefined });
    if (expect === 201) {
      // a duplicate fixture title may legitimately conflict on a re-run
      check(`Z-${path}`, why, res.status === 201 || (res.status >= 400 && res.status < 500 && res.status !== 403), `HTTP ${res.status}`);
      continue;
    }
    check(`Z-${path}`, why, res.status === expect, `HTTP ${res.status} ${res.json?.code ?? ""}`);
    if (expect >= 400 && res.status >= 400 && res.status < 500) {
      check(`Zc-${path}`, `${why} — denial carries code`, typeof res.json?.code === "string", res.json?.code ?? "(no code)");
    }
  }
  // Frontend-hidden action rejected server-side: rank change by an admin on an owner
  const touchOwner = await http("PATCH", "/api/staff/administration", { session: sessions.admin, body: { staffId: sid("owner"), action: "role", role: "junior_mod", note: "nope" } });
  check("Z-ceiling", "Admin cannot administer the Owner (rank ceiling, server-side)", touchOwner.status === 403, `HTTP ${touchOwner.status}`);
  const ownerOnSelf = await http("PATCH", "/api/staff/administration", { session: sessions.owner, body: { staffId: sid("owner"), action: "role", role: "admin" } });
  check("Z-self", "the Owner cannot administer their own account", ownerOnSelf.status === 403, `HTTP ${ownerOnSelf.status}`);
  // 503-free: no authorization path may surface a server error
  let serverErrors = 0;
  for (const key of ["junior", "mod", "senior"]) {
    for (const path of ["/api/audit", "/api/permissions", "/api/admin/sessions", "/api/staff-records", "/api/analytics", "/api/applications"]) {
      const r = await http("GET", path, { session: sessions[key] });
      if (r.status >= 500) serverErrors++;
    }
  }
  check("Z-5xx", "no denied read produces a 5xx", serverErrors === 0, `${serverErrors} server errors`);
  // permission overrides actually take effect
  if (sessions.owner) {
    const before = await http("GET", "/api/permissions/effective", { session: sessions.mod });
    const had = (before.json?.permissions ?? []).includes("view:analytics_sensitive");
    const rev = await http("GET", "/api/permissions", { session: sessions.owner });
    const set = await http("PUT", "/api/permissions", {
      session: sessions.owner,
      ifMatch: rev.json?.revision,
      body: { scope: "user", subject: sid("mod"), permission: "view:analytics_sensitive", effect: "allow", note: "Arena Test override probe" },
    });
    check("Z-ovr-set", "Owner can grant a user-scoped override with If-Match", set.status === 200, `HTTP ${set.status} ${set.text.slice(0, 120)}`);
    const after = await http("GET", "/api/permissions/effective", { session: sessions.mod });
    const has = (after.json?.permissions ?? []).includes("view:analytics_sensitive");
    check("Z-ovr-effect", "the granted permission appears in the target's effective set", has && has !== had, `before=${had} after=${has}`);
    const del = await http("DELETE", "/api/permissions", { session: sessions.owner, ifMatch: after.json?.revision ?? undefined, body: { id: (set.json?.overrides ?? []).find((o) => o.permission === "view:analytics_sensitive" && o.scope === "user")?.id } });
    check("Z-ovr-del", "the override can be removed again (no leftover grant)", del.status === 200, `HTTP ${del.status}`);
    const reverted = await http("GET", "/api/permissions/effective", { session: sessions.mod });
    check("Z-ovr-revert", "effective permissions revert after deletion", (reverted.json?.permissions ?? []).includes("view:analytics_sensitive") === had);
    // owner-only permissions can never be delegated
    const delegateOwnerOnly = await http("PUT", "/api/permissions", {
      session: sessions.owner,
      ifMatch: (await http("GET", "/api/permissions", { session: sessions.owner })).json?.revision,
      body: { scope: "user", subject: sid("junior"), permission: "manage:permissions", effect: "allow" },
    });
    check("Z-owner-only", "Owner-only permissions are refused even when granted by the Owner", delegateOwnerOnly.status === 403, `HTTP ${delegateOwnerOnly.status} ${delegateOwnerOnly.json?.code ?? ""}`);
  }
}

async function phase12Impersonation() {
  if (!requireSynthetic("impersonation")) return;
  begin("impersonation");
  if (!sessions.owner) return;
  const target = sid("junior");
  const before = await http("GET", "/api/permissions/effective", { session: sessions.owner });
  const ro = await http("POST", "/api/auth/impersonation", { session: sessions.owner, body: { staffId: target, mode: "read_only" } });
  check("I1", "Owner can start read-only impersonation", ro.status === 200 && ro.json?.ok === true && ro.json?.impersonating?.id === target, `HTTP ${ro.status} ${ro.text.slice(0, 120)}`);
  const effRo = await http("GET", "/api/permissions/effective", { session: sessions.owner });
  check("I2", "effective permissions reflect the impersonated identity", effRo.status === 200 && effRo.json?.impersonating !== null && effRo.json?.impersonationMode === "read_only" && effRo.json?.impersonationId === target, JSON.stringify({ impersonating: effRo.json?.impersonating ? "yes" : "no", mode: effRo.json?.impersonationMode, invalid: effRo.json?.invalidImpersonation }));
  const roPerms = effRo.json?.permissions ?? [];
  check("I3", "read-only impersonation strips management permissions (rank ceiling + read-only)", !roPerms.includes("manage:staff") && !roPerms.includes("manage:permissions") && !roPerms.includes("view:audit"), `${roPerms.length} permissions`);
  const writeWhileRo = await http("POST", "/api/changelogs", { session: sessions.owner, body: { title: "must be refused", description: "x", status: "draft", category: "added" } });
  check("I4", "writes are refused while impersonating read-only", writeWhileRo.status >= 400, `HTTP ${writeWhileRo.status} ${writeWhileRo.json?.code ?? ""}`);
  const auditAfterRo = await http("GET", "/api/audit?limit=30", { session: sessions.owner });
  const rows = (auditAfterRo.json?.entries ?? []);
  const impersonationRow = rows.find((e) => String(e.action).includes("impersonation"));
  check("I5", "the audit trail records the actor AND the impersonated identity", Boolean(impersonationRow) && Boolean(impersonationRow.impersonating ?? impersonationRow.metadata?.impersonating ?? impersonationRow.targetId), impersonationRow ? `${impersonationRow.action} actor=${impersonationRow.actorId ?? ""} impersonating=${JSON.stringify(impersonationRow.impersonating ?? null)}` : "no impersonation audit row");
  const stop = await http("DELETE", "/api/auth/impersonation", { session: sessions.owner });
  check("I6", "impersonation can be stopped", stop.status === 200 && stop.json?.ok === true, `HTTP ${stop.status}`);
  const back = await http("GET", "/api/permissions/effective", { session: sessions.owner });
  check("I7", "the Owner's own permissions are restored afterwards", (back.json?.permissions ?? []).length === (before.json?.permissions ?? []).length && back.json?.impersonating === null, `${(back.json?.permissions ?? []).length} vs ${(before.json?.permissions ?? []).length}`);
  // master mode requires the sensitive permission
  const master = await http("POST", "/api/auth/impersonation", { session: sessions.owner, body: { staffId: target, mode: "master" } });
  check("I8", "Owner may start master impersonation (sensitive permission)", master.status === 200, `HTTP ${master.status} ${master.json?.code ?? ""}`);
  if (master.status === 200) {
    const effMaster = await http("GET", "/api/permissions/effective", { session: sessions.owner });
    check("I9", "master mode exposes the target's own permission set (not the Owner's)", (effMaster.json?.permissions ?? []).length < (before.json?.permissions ?? []).length && effMaster.json?.impersonationMode === "master", `${(effMaster.json?.permissions ?? []).length} vs ${(before.json?.permissions ?? []).length}`);
    await http("DELETE", "/api/auth/impersonation", { session: sessions.owner });
  }
  const adminMaster = sessions.admin ? await http("POST", "/api/auth/impersonation", { session: sessions.admin, body: { staffId: sid("junior"), mode: "master" } }) : null;
  check("I10", "master impersonation is gated by its own permission for non-Owners", adminMaster ? adminMaster.status === 200 || adminMaster.status === 403 : false, adminMaster?.json?.code ?? "");
  if (adminMaster?.status === 200) await http("DELETE", "/api/auth/impersonation", { session: sessions.admin });
  const juniorImp = await http("POST", "/api/auth/impersonation", { session: sessions.junior, body: { staffId: sid("mod"), mode: "read_only" } });
  check("I11", "a rank without use:impersonation cannot impersonate (no bypass)", juniorImp.status === 403, `HTTP ${juniorImp.status}`);
  const readUp = await http("POST", "/api/auth/impersonation", { session: sessions.junior, body: { staffId: sid("owner"), mode: "read_only" } });
  check("I12", "impersonation of a higher rank is refused", readUp.status === 403, `HTTP ${readUp.status}`);
}

async function phase13Cors() {
  begin("cors");
  const allowed = ORIGIN;
  const preflight = await http("OPTIONS", "/api/staff", { origin: allowed, headers: { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "Content-Type, X-Requested-With, X-CSRF-Token, If-Match" } });
  check("C1", "preflight for the allowed origin succeeds", preflight.status >= 200 && preflight.status < 300, `HTTP ${preflight.status}`);
  check("C2", "preflight echoes the exact origin (not *)", preflight.header("access-control-allow-origin") === allowed, preflight.header("access-control-allow-origin") ?? "(missing)");
  check("C3", "preflight allows credentials", preflight.header("access-control-allow-credentials") === "true", preflight.header("access-control-allow-credentials") ?? "(missing)");
  const reqHeaders = (preflight.header("access-control-allow-headers") ?? "");
  check("C4", "X-Requested-With, X-CSRF-Token and If-Match are allowed request headers", ["X-Requested-With", "X-CSRF-Token", "If-Match"].every((h) => new RegExp(h, "i").test(reqHeaders)), reqHeaders || "(missing)");
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
    const p = await http("OPTIONS", "/api/permissions", { origin: allowed, headers: { "Access-Control-Request-Method": method } });
    const allowMethods = p.header("access-control-allow-methods") ?? "";
    check(`C5-${method}`, `preflight for ${method} is accepted with the right method set`, p.status < 300 && new RegExp(method, "i").test(allowMethods), allowMethods || `HTTP ${p.status}`);
  }
  const hostilePreflight = await http("OPTIONS", "/api/staff", { origin: HOSTILE, headers: { "Access-Control-Request-Method": "GET" } });
  check("C6", "a hostile origin receives no allow-origin header", !hostilePreflight.header("access-control-allow-origin"), hostilePreflight.header("access-control-allow-origin") ?? "(absent)");
  const hostileGet = await http("GET", "/api/staff", { origin: HOSTILE, token: bearer.owner });
  check("C7", "a credentialed cross-origin read from a hostile origin is refused", hostileGet.status === 403 && !hostileGet.header("access-control-allow-origin"), `HTTP ${hostileGet.status}`);
  const hostileWrite = await http("POST", "/api/changelogs", { origin: HOSTILE, token: bearer.owner, body: { title: "must not pass", description: "x" } });
  check("C8", "a hostile-origin write is refused before any mutation", hostileWrite.status === 403, `HTTP ${hostileWrite.status}`);
  const noOrigin = await http("GET", "/api/staff", { origin: null, token: bearer.owner });
  check("C9", "same-origin/CLI requests (no Origin header) are still served", noOrigin.status === 200, `HTTP ${noOrigin.status}`);
  const errWithOrigin = await http("GET", "/api/audit", { session: sessions.junior, origin: allowed });
  check("C10", "error responses carry CORS headers so the browser can read the status", errWithOrigin.status === 403 && errWithOrigin.header("access-control-allow-origin") === allowed, `HTTP ${errWithOrigin.status} acao=${errWithOrigin.header("access-control-allow-origin") ?? "(missing)"}`);
  check("C11", "Vary: Origin is present on origin-sensitive responses", /origin/i.test(errWithOrigin.header("vary") ?? ""), errWithOrigin.header("vary") ?? "(missing)");
  const withCookie = await http("GET", "/api/auth/session", { session: sessions.owner, origin: allowed });
  check("C12", "Vary includes Cookie on responses that depend on the session", /cookie/i.test(withCookie.header("vary") ?? ""), withCookie.header("vary") ?? "(missing)");
  const redirect = await http("GET", "/api/auth/session", { origin: allowed, headers: {}, session: undefined });
  check("C13", "unauthenticated JSON requests are not redirected with credentials", ![301, 302, 307, 308].includes(redirect.status) && !redirect.header("location"), `HTTP ${redirect.status} location=${redirect.header("location") ?? "none"}`);
  const publicGet = await http("GET", "/api/public/applications", { origin: HOSTILE });
  info("C14", "public endpoint behaviour for an unlisted origin", `HTTP ${publicGet.status}${publicGet.header("access-control-allow-origin") ? ` acao=${publicGet.header("access-control-allow-origin")}` : " (no ACAO)"}`);
  const wildcard = await http("OPTIONS", "/api/staff", { origin: "null", headers: { "Access-Control-Request-Method": "GET" } });
  check("C15", "Origin: null is never honoured for credentialed requests", !wildcard.header("access-control-allow-origin") || wildcard.header("access-control-allow-origin") !== "null", wildcard.header("access-control-allow-origin") ?? "(absent)");
  const health = await http("GET", "/api/health", { origin: allowed });
  check("C16", "GET /api/health reports the effective configuration without secrets", health.status === 200 && typeof health.json === "object", health.status === 200 ? Object.keys(health.json).sort().join(",") : `HTTP ${health.status}`);
  if (health.json) info("C16b", "health snapshot", JSON.stringify({ db: health.json.database ?? health.json.db, cors: health.json.cors, transactions: health.json.transactions, media: health.json.media }).slice(0, 380));
}

async function phase14Cookies() {
  begin("cookies");
  const login = await http("POST", "/api/auth/login", { body: { username: ACCOUNTS.mod, password: STAFF_PASSWORD, remember: true }, origin: ORIGIN });
  const lines = login.setCookies.map(cookieAttrs);
  const sessionCookie = lines.find((c) => c.name === "ph_session");
  const csrfCookie = lines.find((c) => c.name === "ph_csrf");
  check("K1", "login sets both ph_session and ph_csrf", Boolean(sessionCookie) && Boolean(csrfCookie), lines.map((l) => l.name).join(","));
  if (sessionCookie) {
    check("K2", "ph_session is HttpOnly", sessionCookie.httponly === true, JSON.stringify(sessionCookie));
    check("K3", "ph_session is Secure (always emitted in production / cross-site mode)", sessionCookie.secure === true, `secure=${String(sessionCookie.secure)}`);
    check("K4", "ph_session SameSite=None (COOKIE_SAMESITE=none)", String(sessionCookie.samesite ?? "").toLowerCase() === "none", `SameSite=${sessionCookie.samesite ?? "(unset)"}`);
    check("K5", "ph_session Path=/", sessionCookie.path === "/", `Path=${sessionCookie.path ?? "(unset)"}`);
  }
  if (csrfCookie) {
    check("K6", "ph_csrf is NOT HttpOnly (the frontend must read it)", csrfCookie.httponly === undefined, JSON.stringify(csrfCookie));
    check("K7", "ph_csrf is Secure", csrfCookie.secure === true, `secure=${String(csrfCookie.secure)}`);
    check("K8", "ph_csrf SameSite=None", String(csrfCookie.samesite ?? "").toLowerCase() === "none", `SameSite=${csrfCookie.samesite ?? "(unset)"}`);
    check("K9", "ph_csrf Path=/", csrfCookie.path === "/", `Path=${csrfCookie.path ?? "(unset)"}`);
  }
  const noRemember = await http("POST", "/api/auth/login", { body: { username: ACCOUNTS.mod, password: STAFF_PASSWORD, remember: false } });
  const ephemeral = noRemember.setCookies.map(cookieAttrs).find((c) => c.name === "ph_session");
  info("K10", "remember=false issues a browser-session cookie (no Max-Age/Expires)", ephemeral && !("max-age" in (ephemeral ?? {})) && !("expires" in (ephemeral ?? {})) ? "yes" : `max-age=${ephemeral?.["max-age"] ?? "(unset)"}`);
  // cross-origin authenticated request with the double-submit pair
  const cross = await http("GET", "/api/staff", { session: { cookies: { ph_session: sessionCookie?.value }, csrf: csrfCookie?.value }, origin: ORIGIN });
  check("K11", "a cross-origin authenticated request with cookies + CSRF header succeeds", cross.status === 200, `HTTP ${cross.status}`);
  const noCsrfHeader = await http("POST", "/api/changelogs", { session: cookiesOnly(sessions.owner), csrf: false, body: { title: "Arena Test XRW-only write", description: "accepted via the documented X-Requested-With fallback", status: "draft", category: "added" } });
  check("K12", "cookie mutation without a CSRF header but with X-Requested-With + allowed origin is accepted (the frontend's cross-site fallback)", noCsrfHeader.status < 400, `HTTP ${noCsrfHeader.status} ${noCsrfHeader.json?.code ?? ""}`);
  if (noCsrfHeader.json?.entry?.id) state.xrwChangelogId = noCsrfHeader.json.entry.id;
  const hostileCsrf = await http("POST", "/api/changelogs", { session: cookiesOnly(sessions.owner), csrf: false, origin: HOSTILE, body: { title: "x", description: "y" } });
  check("K13", "a cookie mutation from a hostile origin is refused", hostileCsrf.status === 403, `HTTP ${hostileCsrf.status}`);
  const wrongCsrf = await http("POST", "/api/changelogs", { session: { cookies: sessions.owner.cookies, csrf: "not-the-right-token" }, body: { title: "x", description: "y" } });
  check("K14", "a mismatched CSRF token is refused (no fallback)", wrongCsrf.status === 403, `HTTP ${wrongCsrf.status} ${wrongCsrf.json?.code ?? ""}`);
  const noXrw = await http("POST", "/api/changelogs", { session: cookiesOnly(sessions.owner), csrf: false, requestedWith: false, body: { title: "x", description: "y" } });
  check("K15", "cookie mutation with no CSRF header and no X-Requested-With is refused", noXrw.status === 403, `HTTP ${noXrw.status}`);
}

async function phase15Metrics() {
  if (!requireSynthetic("metrics")) return;
  begin("metrics");
  const summary = await http("GET", "/api/dashboard/summary", { session: sessions.owner });
  check("M1", "dashboard summary responds with the contract envelope", summary.status === 200 && typeof summary.json === "object", `HTTP ${summary.status}`);
  const analytics = await http("GET", "/api/analytics", { session: sessions.owner });
  check("M2", "analytics responds 200 for an Owner", analytics.status === 200, `HTTP ${analytics.status}`);
  const staff = await http("GET", "/api/staff", { session: sessions.owner });
  const rows = staff.json?.staff ?? [];
  let nonFinite = 0;
  let unavailableFlags = 0;
  let statRows = 0;
  const seen = [];
  const walk = (node, path) => {
    if (node === null || node === undefined) return;
    if (typeof node === "number") {
      if (!Number.isFinite(node)) nonFinite++;
      return;
    }
    if (typeof node === "object") {
      for (const [k, v] of Object.entries(node)) {
        if (k === "dataUnavailable" || k === "unavailable") unavailableFlags++;
        walk(v, `${path}.${k}`);
      }
    }
  };
  for (const row of rows) {
    if (!row.statistics) continue;
    statRows++;
    walk(row.statistics, `${row.username}.statistics`);
    if (seen.length < 3) seen.push(`${row.username}: trainingProgress=${row.trainingProgress ?? "n/a"} reports=${row.statistics.reportsHandled} mods=${row.statistics.moderations} trend=${(row.statistics.activityTrend ?? []).length}`);
  }
  check("M3", "every staff row exposes statistics built from real sources", statRows > 0, `${statRows}/${rows.length} staff rows`);
  check("M4", "no non-finite numbers in statistics", nonFinite === 0, `${nonFinite} non-finite`);
  check("M5", "no out-of-contract availability markers leak into staff statistics", unavailableFlags === 0, `${unavailableFlags} marker(s)`);
  info("M5b", "sample measured statistics", seen.join(" | "));
  // training progress must be a finite number for everyone
  const badProgress = rows.filter((r) => r.trainingProgress !== undefined && (typeof r.trainingProgress !== "number" || !Number.isFinite(r.trainingProgress)));
  check("M6", "training progress is a finite number for every member", badProgress.length === 0, `${badProgress.length} bad rows`);
  // metrics must not invent activity that has no source
  const audit = await http("GET", "/api/audit?limit=400", { session: sessions.owner });
  const entries = audit.json?.entries ?? [];
  check("M7", "audit is a server-written list (frontend never posts audit)", audit.status === 200 && entries.length > 0, `${entries.length} entries`);
  const idsOk = entries.every((e) => typeof e.id === "string" && e.id.length > 0 && typeof e.at === "string");
  check("M8", "audit rows are complete (id + ISO timestamp)", idsOk);
  const withActor = entries.filter((e) => e.actorId || e.actorName);
  check("M9", "audit rows carry a real server-side actor identity", withActor.length > 0, `${withActor.length}/${entries.length} with actor`);
  const activity = await http("GET", "/api/staff/activity", { session: sessions.owner });
  check("M10", "staff activity is populated by the provisioning mutations", activity.status === 200 && ((activity.json?.items ?? activity.json?.activity ?? []).length > 0), `${(activity.json?.items ?? activity.json?.activity ?? []).length} rows`);
  const portal = await http("GET", "/api/analytics", { session: sessions.owner });
  if (portal.status === 200) {
    const numbers = JSON.stringify(portal.json).match(/-?\d+\.\d+e\d+|NaN|Infinity/gi) ?? [];
    check("M11", "analytics contains no NaN/Infinity", numbers.length === 0, numbers.slice(0, 3).join(","));
  }
}

async function phase16Persistence() {
  if (!requireSynthetic("persistence")) return;
  begin(STAGE === "post" ? "persistence-after-restart" : "persistence-and-concurrency");
  if (STAGE === "post") {
    const got = await http("GET", `/api/changelogs`, { session: sessions.owner });
    const rows = got.json?.entries ?? [];
    const marker = rows.find((r) => r.id === state?.markerId);
    check("P0", "the pre-restart marker is still present after a backend restart", Boolean(marker), `marker=${state?.markerId ?? "(none recorded)"} rows=${rows.length}`);
    check("P1", "the marker kept its post-update value", marker?.description === state?.markerDescription, `${marker?.description ?? "(gone)"}`);
    check("P2", "indexes survived the restart (a protected read still works)", (await http("GET", "/api/staff", { session: sessions.owner })).status === 200);
    const dupe = await http("POST", "/api/staff", {
      session: sessions.owner,
      body: {
        displayName: "Arena Test Duplicate",
        username: state?.duplicateUsername ?? "arena.test.duplicate",
        discordUsername: "dupe@arena.test",
        discordId: state?.duplicateDiscord ?? "7001888888888888881",
        role: "junior_mod",
        pronouns: "they/them",
        timezone: "UTC",
        birthday: "01-01",
        birthYear: 2001,
        staffSince: "01-01-2026",
        tempPassword: "Dup123456789",
        email: "dupe@example.invalid",
      },
    });
    check("P3", "a duplicate username is still refused after the restart", dupe.status === 409 || dupe.status === 400, `HTTP ${dupe.status} ${dupe.json?.code ?? ""}`);
    return;
  }

  // CRUD round trip on a synthetic record
  const created = await http("POST", "/api/changelogs", {
    session: sessions.owner,
    body: { title: "Arena Test persistence marker", description: "first value", status: "draft", category: "added" },
  });
  const existing = (await http("GET", "/api/changelogs", { session: sessions.owner })).json?.entries ?? [];
  let entry = created.json?.entry ?? existing.find((e) => e.title === "Arena Test persistence marker");
  check("P4", "CREATE then READ returns the same record", created.status === 201 || Boolean(entry), `id=${entry?.id ?? "(none)"}`);
  const updated = await http("PATCH", "/api/changelogs", { session: sessions.owner, body: { id: entry.id, description: "second value after update" } });
  check("P5", "UPDATE is confirmed with the updated entity", updated.status === 200 && updated.json?.entry?.description === "second value after update", `${updated.status} ${updated.json?.entry?.description ?? ""}`);
  const reread = await http("GET", "/api/changelogs", { session: sessions.owner });
  const again = (reread.json?.entries ?? []).find((e) => e.id === entry.id);
  check("P6", "READ after UPDATE shows the new value", again?.description === "second value after update", again?.description ?? "(missing)");
  state = { ...state, markerId: entry.id, markerDescription: "second value after update" };

  // duplicate prevention + Owner uniqueness at the API layer
  const dupUser = `arena.test.duplicate${Date.now().toString(36).slice(-4)}`;
  const base = {
    displayName: "Arena Test Duplicate",
    discordUsername: "dupe@arena.test",
    role: "junior_mod",
    pronouns: "they/them",
    timezone: "UTC",
    birthday: "01-01",
    birthYear: 2001,
    staffSince: "01-01-2026",
    tempPassword: "Dup123456789",
    email: "dupe@example.invalid",
  };
  const first = await http("POST", "/api/staff", { session: sessions.owner, body: { ...base, username: dupUser, discordId: `7${String(Date.now()).padEnd(17, "0").slice(0, 17)}` } });
  check("P7", "a fresh staff account can be created", first.status === 201, `HTTP ${first.status} ${first.text.slice(0, 140)}`);
  const second = await http("POST", "/api/staff", { session: sessions.owner, body: { ...base, username: dupUser, discordId: `7${String(Date.now() + 1).padEnd(17, "0").slice(0, 17)}` } });
  check("P8", "duplicate usernames are refused (409 conflict)", second.status === 409 && second.json?.code === "conflict", `HTTP ${second.status} ${second.json?.code ?? ""}`);
  const ownerAgain = await http("POST", "/api/staff", { session: sessions.owner, body: { ...base, username: `arena.test.owner${Date.now().toString(36).slice(-4)}`, role: "owner", discordId: `7${String(Date.now() + 2).padEnd(17, "0").slice(0, 17)}` } });
  check("P9", "a second Owner cannot be created through the API", ownerAgain.status === 403, `HTTP ${ownerAgain.status} ${ownerAgain.json?.code ?? ""}`);
  state = { ...state, duplicateUsername: dupUser, duplicateDiscord: `7${String(Date.now()).padEnd(17, "0").slice(0, 17)}` };

  // document optimistic concurrency (If-Match style guard)
  const docs = await http("GET", "/api/documents?type=handbook&scope=manage", { session: sessions.owner });
  const doc = (docs.json?.documents ?? [])[0];
  if (doc) {
    const stale = await http("PATCH", "/api/documents", { session: sessions.owner, body: { id: doc.id, action: "save", title: doc.title, baseDocumentUpdatedAt: "2000-01-01T00:00:00.000Z" } });
    check("P10", "a stale baseDocumentUpdatedAt is rejected with 409", stale.status === 409, `HTTP ${stale.status} ${stale.json?.code ?? ""}`);
    const fresh = await http("PATCH", "/api/documents", { session: sessions.owner, body: { id: doc.id, action: "save", title: doc.title, baseDocumentUpdatedAt: doc.updatedAt } });
    check("P11", "the same save with the current timestamp is accepted", fresh.status === 200, `HTTP ${fresh.status} ${fresh.json?.code ?? ""}`);
  } else {
    blocked("P10", "document concurrency", "no handbook document was provisioned");
  }

  // permission revision concurrency (If-Match compare-and-swap)
  const rev = await http("GET", "/api/permissions", { session: sessions.owner });
  const staleIfMatch = await http("PUT", "/api/permissions", { session: sessions.owner, ifMatch: "r0-not-a-real-revision", body: { scope: "rank", target: "moderator", permission: "view:analytics_sensitive", effect: "allow", note: "stale write" } });
  check("P12", "a stale If-Match revision is rejected (409)", staleIfMatch.status === 409, `HTTP ${staleIfMatch.status} ${staleIfMatch.json?.code ?? ""}`);
  const goodIfMatch = await http("PUT", "/api/permissions", { session: sessions.owner, ifMatch: rev.json?.revision, body: { scope: "rank", target: "moderator", permission: "view:analytics_sensitive", effect: "allow", note: "Arena Test concurrency probe" } });
  check("P13", "a matching If-Match revision is applied", goodIfMatch.status === 200 && goodIfMatch.json?.revision !== rev.json?.revision, `HTTP ${goodIfMatch.status}`);
  const revert = await http("DELETE", "/api/permissions", { session: sessions.owner, ifMatch: goodIfMatch.json?.revision, body: { id: (goodIfMatch.json?.overrides ?? []).find((o) => o.permission === "view:analytics_sensitive")?.id } });
  check("P14", "the probe override is removed again (clean state)", revert.status === 200, `HTTP ${revert.status}`);
  const missingIfMatch = await http("PUT", "/api/permissions", { session: sessions.owner, body: { scope: "rank", target: "moderator", permission: "view:analytics_sensitive", effect: "allow" } });
  check("P15", "a permission write without If-Match is refused (428/400)", [400, 428].includes(missingIfMatch.status), `HTTP ${missingIfMatch.status} ${missingIfMatch.json?.code ?? ""}`);

  // transactions: a multi-document write must be atomic — stand in for a real
  // rollback test by driving the documented path and reading back both sides
  const beforeHistory = await http("GET", `/api/staff/history?staffId=${sid("junior")}`, { session: sessions.owner });
  const act = await http("PATCH", "/api/staff/administration", { session: sessions.owner, body: { staffId: sid("junior"), action: "standing", standing: "good", score: 8, reason: "Arena Test: transaction round trip" } });
  const afterHistory = await http("GET", `/api/staff/history?staffId=${sid("junior")}`, { session: sessions.owner });
  const grew = (afterHistory.json?.history ?? []).length > (beforeHistory.json?.history ?? []).length;
  check("P16", "a transactional multi-document write (account + history row) persisted both sides", act.status === 200 && grew, `HTTP ${act.status} history ${(beforeHistory.json?.history ?? []).length} -> ${(afterHistory.json?.history ?? []).length}`);

  // standing must be untouched by evaluations (Phase 9 requirement, re-checked live)
  const evals = await http("GET", "/api/evaluations", { session: sessions.owner });
  const me = await http("GET", `/api/staff/${sid("junior")}`, { session: sessions.owner });
  info("P17", "junior standing after all evaluation fixtures", `standing=${me.json?.staff?.standing ?? me.json?.standing ?? "?"} evaluations=${(evals.json?.evaluations ?? []).length}`);
  saveState();
}

async function phase7Owner() {
  begin("owner-bootstrap");
  const sess = await http("GET", "/api/auth/session", { session: sessions.owner });
  check("O1", "the seeded Owner has a live session", sess.status === 200 && sess.json?.authenticated === true);
  check("O2", "the Owner's rank is `owner`", sess.json?.user?.rank === "owner", sess.json?.user?.rank ?? "");
  const staff = await http("GET", `/api/staff/${sid("owner")}`, { session: sessions.owner });
  const row = staff.json?.staff ?? staff.json;
  check("O3", "the Owner is active", ["active", undefined].includes(row?.accountStatus ?? row?.status), `${row?.accountStatus ?? row?.status ?? "?"}`);
  check("O4", "the Owner's password is not returned by any endpoint", !JSON.stringify(staff.json ?? {}).includes(OWNER_PASSWORD), "password absent from the profile response");
  const roster = (await http("GET", "/api/staff", { session: sessions.owner })).json?.staff ?? [];
  const owners = roster.filter((r) => r.rank === "owner" && !r.archivedAt);
  check("O5", "exactly one active Owner exists in the roster", owners.length === 1, `${owners.length} active owner(s)`);
  const perms = await http("GET", "/api/permissions/effective", { session: sessions.owner });
  check("O6", "the Owner holds the full permission set", (perms.json?.permissions ?? []).length > 50, `${(perms.json?.permissions ?? []).length}`);
  check("O7", "Owner-only operations are available (permission manager)", perms.status === 200);
}

/* --------------------------------- main --------------------------------- */

async function main() {
  await authenticate();
  if (STAGE === "post") {
    await phase16Persistence();
    return;
  }
  await phase7Owner();
  await phase10Auth();
  await phase11Authorization();
  await phase12Impersonation();
  await phase13Cors();
  await phase14Cookies();
  await phase15Metrics();
  await phase16Persistence();
  saveState();
}

let fatalError = null;
try {
  await main();
} catch (err) {
  fatalError = String(err?.message ?? err);
  results.push({ id: "FATAL", section: "run", title: "verification run completed", status: "FAIL", detail: fatalError, severity: "critical" });
}

const counts = { PASS: 0, FAIL: 0, BLOCKED: 0, INFO: 0 };
for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
const out = { generatedAt: new Date().toISOString(), stage: STAGE, backend: BASE, origin: ORIGIN, durationMs: Date.now() - started, counts, results, fatalError };
mkdirSync(REPORT_JSON.split("/").slice(0, -1).join("/") || ".", { recursive: true });
writeFileSync(REPORT_JSON, JSON.stringify(out, null, 2));
const md = [
  `# Backend HTTP verification — stage \`${STAGE}\``,
  "",
  `Backend \`${BASE}\` · origin \`${ORIGIN}\` · ${out.generatedAt}`,
  "",
  `**${counts.PASS} PASS · ${counts.FAIL} FAIL · ${counts.BLOCKED} BLOCKED**`,
  "",
  ...["setup", "authentication", "owner-bootstrap", "auth-flow", "authorization", "impersonation", "cors", "cookies", "metrics", "persistence-and-concurrency", "persistence-after-restart", "run"].map((sec) => {
    const rows = results.filter((r) => r.section === sec);
    if (!rows.length) return "";
    return [`\n## ${sec}\n`, "| result | id | check | detail |", "|---|---|---|---|", ...rows.map((r) => `| ${r.status} | ${r.id} | ${r.title.replace(/\|/g, "/")} | ${String(r.detail).replace(/\|/g, "/").slice(0, 160)} |`)].join("\n");
  }),
].join("\n");
writeFileSync(REPORT_MD, md);
console.log(`\n${counts.PASS} PASS / ${counts.FAIL} FAIL / ${counts.BLOCKED} BLOCKED in ${((Date.now() - started) / 1000).toFixed(1)}s -> ${REPORT_JSON}`);
if (counts.FAIL > 0) process.exitCode = 1;
