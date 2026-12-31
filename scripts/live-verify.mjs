#!/usr/bin/env node
/**
 * Black-box verification of a RUNNING Pride Portal backend over real HTTP.
 *
 *   node scripts/live-verify.mjs                      # loopback, unauthenticated checks
 *   BASE_URL=http://127.0.0.1:3000 node scripts/live-verify.mjs
 *   LIVE_USERNAME=... LIVE_PASSWORD=... node scripts/live-verify.mjs   # + authenticated sequence
 *
 * It models the frontend's API transport: it sends the frontend Origin and
 * X-Requested-With headers, keeps a cookie jar, optionally echoes the CSRF
 * token, and inspects raw response headers. This is an HTTP client, not a real
 * browser; use scripts/browser-e2e.mjs for browser-engine coverage.
 *
 * Environment
 *   BASE_URL           backend under test        (default: production backend)
 *   FRONTEND_ORIGIN    origin the browser sends  (default: production frontend)
 *   LIVE_USERNAME / LIVE_PASSWORD
 *                      OPTIONAL credentials for a real staff account. Supply them
 *                      through environment variables or CI secrets ONLY — never
 *                      commit them. Without them every unauthenticated check
 *                      still runs and the authenticated sequence is skipped.
 *   LIVE_MUTATE=1      also run ONE reversible mutation (own settings round trip)
 *                      to prove write -> persist -> re-read. Off by default so a
 *                      production run never writes unless you ask.
 *   LIVE_EXPECT_SAMESITE   expected SameSite of the session cookie (default:
 *                      "None" for https BASE_URL, "Lax" otherwise)
 *   LIVE_E2E=1         disposable-environment mode (CI against a local server):
 *                      enables the rate-limit burst and lets the script rotate a
 *                      temporary password (LIVE_NEW_PASSWORD). NEVER use against
 *                      production.
 *   REPORT_JSON / REPORT_MD   report paths (default live-verify-report.{json,md})
 *   LIVE_STRICT=1      exit non-zero on "hardening" failures too
 *
 * Exit status: 1 when any CRITICAL check fails (or any check in strict mode).
 * Credentials, tokens and cookie values are never printed or written to reports.
 */
import { writeFileSync } from "node:fs";

import { localTestOrigin } from "./local-test-origin.mjs";
const BASE = localTestOrigin(process.env.BASE_URL || "http://127.0.0.1:3000");
const ORIGIN = (process.env.FRONTEND_ORIGIN || "https://portal.example.invalid").replace(/\/+$/, "");
const USERNAME = process.env.LIVE_USERNAME || "";
const PASSWORD = process.env.LIVE_PASSWORD || "";
const MUTATE = process.env.LIVE_MUTATE === "1";
const E2E = process.env.LIVE_E2E === "1";
const STRICT = process.env.LIVE_STRICT === "1";
const IS_HTTPS = BASE.startsWith("https://");
const EXPECT_SAMESITE = (process.env.LIVE_EXPECT_SAMESITE || (IS_HTTPS ? "None" : "Lax")).toLowerCase();
const REPORT_JSON = process.env.REPORT_JSON || "live-verify-report.json";
const REPORT_MD = process.env.REPORT_MD || "live-verify-report.md";
const EVIL = "https://evil.example";

/* ------------------------------- reporting ------------------------------ */

const results = [];
let section = "";
function record(id, title, status, _detail, severity = "critical") {
  // Keep status evidence, never upstream bodies, cookie jars or browser diagnostics.
  results.push({ id, title, status, detail: "", section, severity });
  console.log(`[${status}] ${id} ${title}`);
}
function containsSecretField(value) {
  return value !== null && typeof value === "object" && Object.entries(value).some(([key, child]) =>
    /^(password|passwordHash|accessToken|refreshToken)$/i.test(key) || containsSecretField(child));
}
function check(id, title, ok, detail = "", severity = "critical") {
  record(id, title, ok ? "PASS" : "FAIL", ok ? "" : detail, severity);
  return ok;
}
function begin(name) {
  section = name;
  console.log(`\n## ${name}`);
}

/* --------------------------------- HTTP --------------------------------- */

let ipSeq = 0;
/** Unique client address per request so local runs never share a rate-limit bucket. */
function fakeIp() {
  ipSeq += 1;
  return `10.77.${(ipSeq >> 8) & 255}.${ipSeq & 255}`;
}

async function rawHttp(method, path, opts = {}) {
  const headers = { Accept: "application/json", ...(opts.headers || {}) };
  if (opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
  if (opts.origin === null) delete headers.Origin;
  if (opts.jar) {
    const cookie = Object.entries(opts.jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.Cookie = cookie;
  }
  if (opts.csrf) headers["X-CSRF-Token"] = opts.csrf;
  if (opts.requestedWith === false) delete headers["X-Requested-With"];
  else headers["X-Requested-With"] = "XMLHttpRequest";
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  if (opts.localIp !== false && !IS_HTTPS) headers["X-Forwarded-For"] = fakeIp();
  let body;
  if (opts.rawBody !== undefined) {
    body = opts.rawBody;
    headers["Content-Type"] = "application/json";
  } else if (opts.json !== undefined) {
    body = JSON.stringify(opts.json);
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(25_000),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return {
    status: res.status,
    headers: res.headers,
    setCookies: typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [],
    text,
    json,
    h: (name) => res.headers.get(name),
  };
}

function absorb(jar, setCookies) {
  for (const line of setCookies) {
    const [pair] = line.split(";");
    const eq = pair.indexOf("=");
    if (eq < 1) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const maxAge = /max-age=(\d+)/i.exec(line);
    if (value === "" || (maxAge && Number(maxAge[1]) === 0)) delete jar[name];
    else jar[name] = value;
  }
}

function cookieAttrs(line) {
  const [pair, ...attrs] = line.split(";").map((p) => p.trim());
  const out = { name: pair.slice(0, pair.indexOf("=")) };
  for (const a of attrs) {
    const i = a.indexOf("=");
    if (i === -1) out[a.toLowerCase()] = true;
    else out[a.slice(0, i).toLowerCase()] = a.slice(i + 1);
  }
  return out;
}

const has = (list, item) => (list || "").toLowerCase().split(",").map((s) => s.trim()).includes(item.toLowerCase());
const credentialedOk = (r, origin = ORIGIN) =>
  r.h("access-control-allow-origin") === origin && r.h("access-control-allow-credentials") === "true";
const noCors = (r) => !r.h("access-control-allow-origin") && !r.h("access-control-allow-credentials");

/** Every response seen with credentials semantics; used for the "never *" rule. */
const wildcardViolations = [];
async function http(method, path, opts) {
  const r = await rawHttp(method, path, opts);
  if (r.h("access-control-allow-origin") === "*" && r.h("access-control-allow-credentials") === "true") {
    wildcardViolations.push(`${method} ${path}`);
  }
  return r;
}

/* ------------------------------ route catalogue ------------------------- */

const PROTECTED_GET = [
  "/api/staff", "/api/staff/activity", "/api/staff/history?staffId=x", "/api/dashboard/summary",
  "/api/analytics", "/api/announcements", "/api/audit", "/api/auth/login-history", "/api/auth/sessions",
  "/api/admin/sessions", "/api/admin/login-history", "/api/backgrounds", "/api/calendar-events",
  "/api/changelogs", "/api/commendations", "/api/documents", "/api/documents/bookmarks",
  "/api/evaluation-schedules", "/api/evaluations", "/api/evaluations/templates", "/api/notifications",
  "/api/permissions", "/api/permissions/effective", "/api/permissions/targets", "/api/profile-links",
  "/api/records", "/api/requests", "/api/search?q=test", "/api/settings", "/api/staff-records",
  "/api/suggestions", "/api/teams", "/api/training", "/api/training/assignments", "/api/training/catalog",
  "/api/applications", "/api/applications/submissions",
];
const PROTECTED_MUTATIONS = [
  ["POST", "/api/staff"], ["PATCH", "/api/staff/administration"], ["POST", "/api/auth/password"],
  ["POST", "/api/auth/impersonation"], ["PUT", "/api/permissions"], ["POST", "/api/media/sign"],
  ["POST", "/api/announcements"], ["POST", "/api/documents"], ["POST", "/api/requests"],
  ["PUT", "/api/settings"], ["POST", "/api/teams"], ["POST", "/api/records"],
  ["DELETE", "/api/auth/sessions?id=x"], ["POST", "/api/auth/session/renew"],
];
const PREFLIGHT_PATHS = [
  "/api/auth/login", "/api/auth/logout", "/api/auth/session", "/api/auth/session/renew",
  "/api/auth/password", "/api/staff", "/api/staff/administration", "/api/permissions",
  "/api/settings", "/api/dashboard/summary", "/api/announcements", "/api/documents",
  "/api/media/sign", "/api/requests", "/api/applications", "/api/audit",
  "/api/staff/staff_x", "/api/teams/team_x/members",
];
const UNAVAILABLE = [
  "/api/setup", "/api/bootstrap", "/api/bootstrap/access", "/api/bootstrap/plan", "/api/bootstrap/execute",
  "/api/init", "/api/seed", "/api/register", "/api/auth/register",
  "/api/auth/reset", "/api/auth/forgot-password", "/api/debug", "/api/admin/seed", "/api/test",
  "/api/applications/public",
];
// New bootstrap routes intentionally export only their documented method. The
// legacy unavailable paths are still probed with both GET and POST; do not
// mistake a framework 405 for an enabled route or weaken the legacy 404 check.
const UNAVAILABLE_METHODS = {
  "/api/bootstrap/access": ["POST"],
  "/api/bootstrap/plan": ["GET"],
  "/api/bootstrap/execute": ["POST"],
};

/* --------------------------------- checks ------------------------------- */

async function deploymentAndHealth() {
  begin("A. Deployment & health");
  const h = await http("GET", "/api/health", { origin: null });
  check("A1", "GET /api/health is 200 with ok=true", h.status === 200 && h.json?.ok === true, `HTTP ${h.status} ${h.text.slice(0, 160)}`);
  check("A2", "database reports connected", h.json?.database === "connected", `database=${h.json?.database}`);
  record("A3", "media (Cloudinary)", "INFO", String(h.json?.media), "info");
  check("A3b", "the unauthenticated health probe does not publish the CORS allow-list",
    !h.json?.cors || !("allowedOrigins" in h.json.cors), "cors.allowedOrigins is present (deployed build predates the fix)", "hardening");
  const dep = h.json?.deployment;
  record("A4", "deployed build", "INFO", dep ? `env=${dep.environment} commit=${dep.commit ?? "n/a"} ref=${dep.ref ?? "n/a"}` : "health predates deployment diagnostics (older build)", "info");
  const diag = await http("GET", `/api/health?origin=${encodeURIComponent(ORIGIN)}`, { origin: null });
  if (diag.json?.cors && "originAllowed" in diag.json.cors) {
    check("A5", `deployed CORS_ORIGINS recognises ${ORIGIN}`, diag.json.cors.originAllowed === true,
      `configuredOrigins=${diag.json.cors.configuredOrigins} invalidEntries=${diag.json.cors.invalidEntries} — CORS_ORIGINS on the DEPLOYED build does not include this exact origin (scheme + host, no trailing slash); fix it in Vercel and REDEPLOY`);
    record("A6", "cookie mode on deployment", "INFO", JSON.stringify(diag.json.cookies), "info");
    if (diag.json.warnings?.length) record("A7", "deployment warnings", "INFO", diag.json.warnings.join(" | "), "info");
  } else {
    record("A5", "deployed CORS_ORIGINS diagnostics", "SKIP", "this build predates /api/health?origin= — use the B-section header checks", "info");
  }
}

async function corsChecks() {
  begin("B. CORS (what the browser inspects)");
  const pf = await http("OPTIONS", "/api/auth/login", {
    headers: { "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type,x-csrf-token,x-requested-with" },
  });
  check("B1", "preflight POST /api/auth/login from the frontend origin -> 2xx", pf.status >= 200 && pf.status < 300, `HTTP ${pf.status}`);
  check("B2", "preflight echoes the exact origin + Allow-Credentials: true", credentialedOk(pf),
    `ACAO=${pf.h("access-control-allow-origin")} ACAC=${pf.h("access-control-allow-credentials")}`);
  check("B3", "preflight allows POST and the CSRF / content-type headers",
    has(pf.h("access-control-allow-methods"), "POST") && has(pf.h("access-control-allow-headers"), "content-type") &&
      has(pf.h("access-control-allow-headers"), "x-csrf-token") && has(pf.h("access-control-allow-headers"), "x-requested-with"),
    `methods=${pf.h("access-control-allow-methods")} headers=${pf.h("access-control-allow-headers")}`);
  check("B4", "preflight sets Vary: Origin", has(pf.h("vary"), "origin"), `Vary=${pf.h("vary")}`, "hardening");

  const sess = await http("GET", "/api/auth/session");
  check("B5", "GET /api/auth/session -> 200 + ACAO echo + credentials", sess.status === 200 && credentialedOk(sess),
    `HTTP ${sess.status} ACAO=${sess.h("access-control-allow-origin")} ACAC=${sess.h("access-control-allow-credentials")}`);
  check("B6", "unauthenticated session probe body is { authenticated:false, user:null }",
    sess.json?.authenticated === false && sess.json?.user === null, sess.text.slice(0, 120));

  const bad = await http("POST", "/api/auth/login", { json: { username: "live-verify-nonexistent", password: "not-a-real-password-123" } });
  // The contract's answer for wrong credentials is 401 `invalid_credentials` — a
  // generic `unauthorized` code is what a MISSING session returns, and conflating
  // them would hide the difference this check exists to prove.
  check("B7", "POST /api/auth/login with bad credentials -> 401 invalid_credentials", bad.status === 401 && bad.json?.code === "invalid_credentials", `HTTP ${bad.status} ${bad.text.slice(0, 120)}`);
  check("B8", "...and the 401 still carries CORS headers (browser can read it)", credentialedOk(bad), `ACAO=${bad.h("access-control-allow-origin")}`);

  const protectedRes = await http("GET", "/api/staff");
  check("B9", "401 on a protected route carries CORS headers", protectedRes.status === 401 && credentialedOk(protectedRes), `HTTP ${protectedRes.status} ACAO=${protectedRes.h("access-control-allow-origin")}`);

  const evilPf = await http("OPTIONS", "/api/auth/login", { origin: EVIL, headers: { "Access-Control-Request-Method": "POST" } });
  check("B10", "disallowed origin: preflight rejected (403) with no CORS headers", evilPf.status === 403 && noCors(evilPf), `HTTP ${evilPf.status} ACAO=${evilPf.h("access-control-allow-origin")}`);
  const evilGet = await http("GET", "/api/auth/session", { origin: EVIL });
  check("B11", "disallowed origin: response carries no CORS headers", noCors(evilGet), `ACAO=${evilGet.h("access-control-allow-origin")}`);
  const nullOrigin = await http("OPTIONS", "/api/auth/login", { origin: "null", headers: { "Access-Control-Request-Method": "POST" } });
  check("B12", "`Origin: null` is never allowed", nullOrigin.status === 403 && noCors(nullOrigin), `HTTP ${nullOrigin.status}`);
  const evilPost = await http("POST", "/api/auth/logout", { origin: EVIL });
  check("B13", "cross-site POST from a disallowed origin is refused (403)", evilPost.status === 403 && noCors(evilPost), `HTTP ${evilPost.status}`);

  const unknown = await http("GET", "/api/applications/public");
  check("B14", "404 for an unknown API route carries CORS headers", unknown.status === 404 && credentialedOk(unknown), `HTTP ${unknown.status} ACAO=${unknown.h("access-control-allow-origin")}`, "hardening");
  check("B15", "404 for an unknown API route is JSON { error, code }", unknown.json?.code === "not_found", unknown.text.slice(0, 80), "hardening");
  const wrongMethod = await http("GET", "/api/auth/login");
  check("B16", "405 (wrong method) carries CORS headers", wrongMethod.status === 405 && credentialedOk(wrongMethod), `HTTP ${wrongMethod.status} ACAO=${wrongMethod.h("access-control-allow-origin")}`, "hardening");

  // URL hygiene: a redirect response carries no CORS headers, and browsers refuse
  // to follow a redirect on a preflight, so sloppy URLs surface as opaque
  // "missing Access-Control-Allow-Origin" errors.
  const slash = await http("GET", "/api/auth/session/");
  check("B19", "trailing-slash URL (/api/auth/session/) is served directly with CORS headers, not redirected",
    slash.status === 200 && credentialedOk(slash), `HTTP ${slash.status} location=${slash.h("location")} ACAO=${slash.h("access-control-allow-origin")}`);
  const slashPf = await http("OPTIONS", "/api/auth/login/", { headers: { "Access-Control-Request-Method": "POST" } });
  check("B20", "preflight on a trailing-slash URL (/api/auth/login/) succeeds (browsers cannot follow redirects on preflight)",
    slashPf.status === 204 && credentialedOk(slashPf), `HTTP ${slashPf.status} location=${slashPf.h("location")}`);
  const dbl = await http("GET", "//api/auth/session", { path: true });
  record("B21", "double-slash URL (//api/auth/session — e.g. API base URL with a trailing slash + '/api/...')", "INFO",
    `HTTP ${dbl.status}${dbl.h("location") ? ` -> ${dbl.h("location")}` : ""} ACAO=${dbl.h("access-control-allow-origin") ?? "none"} (a redirect has no CORS headers; the frontend must not emit '//api')`, "info");

  const failures = [];
  for (const p of PREFLIGHT_PATHS) {
    const r = await http("OPTIONS", p, { headers: { "Access-Control-Request-Method": "GET" } });
    if (!(r.status === 204 && credentialedOk(r))) failures.push(`${p}:${r.status}`);
  }
  check("B17", `preflight succeeds on ${PREFLIGHT_PATHS.length} sampled routes`, failures.length === 0, failures.join(", "));
  check("B18", "never `Access-Control-Allow-Origin: *` together with credentials", wildcardViolations.length === 0, wildcardViolations.join(", "));
}

async function cookieConfiguration() {
  begin("B2. Cookie configuration visible without credentials");
  // POST /api/auth/logout without a session changes nothing, but its Set-Cookie
  // headers are built with the SAME attributes as the real session cookies, so
  // they reveal the deployed cookie mode (SameSite / Secure / HttpOnly).
  const r = await http("POST", "/api/auth/logout", { json: {} });
  check("B2.1", "POST /api/auth/logout (no session) -> 200 with CORS headers", r.status === 200 && credentialedOk(r), `HTTP ${r.status}`);
  const cookies = r.setCookies.map(cookieAttrs);
  const session = cookies.find((c) => c.name === "ph_session");
  const csrf = cookies.find((c) => c.name === "ph_csrf");
  check("B2.2", "session cookie attributes: HttpOnly, Path=/, Max-Age=0 on logout", Boolean(session?.httponly) && session?.path === "/" && Number(session?.["max-age"]) === 0, JSON.stringify(session ?? {}));
  check("B2.3", "CSRF cookie is readable by JS (not HttpOnly)", Boolean(csrf) && !csrf.httponly, JSON.stringify(csrf ?? {}));
  check("B2.4", `cookies are Secure${IS_HTTPS ? "" : " (not required on http)"}`, !IS_HTTPS || (Boolean(session?.secure) && Boolean(csrf?.secure)), "missing Secure");
  check("B2.5", `cookies use SameSite=${EXPECT_SAMESITE} (a cross-site frontend REQUIRES None => COOKIE_SAMESITE=none on the backend)`,
    (session?.samesite || "").toLowerCase() === EXPECT_SAMESITE && (csrf?.samesite || "").toLowerCase() === EXPECT_SAMESITE,
    `session SameSite=${session?.samesite} csrf SameSite=${csrf?.samesite}`);
  if (process.env.EXTRA_ORIGINS) {
    for (const origin of process.env.EXTRA_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)) {
      const x = await http("OPTIONS", "/api/auth/login", { origin, headers: { "Access-Control-Request-Method": "POST" } });
      record(`B2.x`, `other origin ${origin}`, "INFO", x.status === 204 && x.h("access-control-allow-origin") === origin ? "ALLOWED" : `rejected (HTTP ${x.status})`, "info");
    }
  }
}

async function responseHardening() {
  begin("B3. Response hardening headers");
  // An authenticated-style JSON endpoint: whatever protects it protects the rest of /api.
  const r = await http("GET", "/api/auth/session");
  const h = (n) => (r.h(n) || "").toLowerCase();
  check("B3.1", "API responses are `X-Content-Type-Options: nosniff` and `Cache-Control: ...no-store`",
    h("x-content-type-options") === "nosniff" && /no-store/.test(h("cache-control")), `nosniff=${h("x-content-type-options") || "-"} cache-control=${h("cache-control") || "-"}`, "hardening");
  check("B3.2", "API responses lock down framing and content (`X-Frame-Options: DENY`, CSP `default-src 'none'`)",
    h("x-frame-options") === "deny" && /default-src 'none'/.test(h("content-security-policy")), `x-frame-options=${h("x-frame-options") || "-"} csp=${h("content-security-policy") || "-"}`, "hardening");
  check("B3.3", "HSTS is sent over https", !IS_HTTPS || Boolean(r.h("strict-transport-security")), "no Strict-Transport-Security header", "hardening");
  check("B3.4", "no framework fingerprint (`X-Powered-By`)", !r.h("x-powered-by"), `x-powered-by=${r.h("x-powered-by")}`, "hardening");
  check("B3.5", "every response carries an X-Request-Id for log correlation", Boolean(r.h("x-request-id")), "missing X-Request-Id", "hardening");
  check("B3.6", "`Vary` includes Origin (a shared cache must never serve one origin's CORS answer to another)", /origin/.test(h("vary")), `vary=${h("vary") || "-"}`, "hardening");
}

async function unavailableRoutes() {
  begin("C. Intentionally unavailable routes stay unavailable");
  const bad = [];
  for (const p of UNAVAILABLE) {
    for (const method of UNAVAILABLE_METHODS[p] ?? ["GET", "POST"]) {
      const r = await http(method, p, { json: method === "POST" ? {} : undefined });
      if (r.status < 400) bad.push(`${method} ${p}:${r.status}`);
      else if (r.status !== 404) bad.push(`${method} ${p}:${r.status}(expected 404)`);
    }
  }
  check("C1", `${UNAVAILABLE.length} setup/seed/register/reset/debug paths return 404 for their reviewed methods`, bad.length === 0, bad.join(", "));
}

async function unauthenticatedProtection() {
  begin("D. Unauthenticated access is refused");
  const failures = [];
  for (const p of PROTECTED_GET) {
    const r = await http("GET", p);
    if (r.status !== 401 || r.json?.code !== "unauthorized") failures.push(`GET ${p}:${r.status}`);
  }
  check("D1", `${PROTECTED_GET.length} protected GET routes -> 401 { code: unauthorized }`, failures.length === 0, failures.join(", "));
  const mut = [];
  for (const [method, p] of PROTECTED_MUTATIONS) {
    const r = await http(method, p, { json: {} });
    if (r.status !== 401) mut.push(`${method} ${p}:${r.status}`);
  }
  check("D2", `${PROTECTED_MUTATIONS.length} protected mutations without a session -> 401`, mut.length === 0, mut.join(", "));
  const badBearer = await http("GET", "/api/staff", { bearer: "not.a.real.token" });
  check("D3", "forged Bearer token -> 401", badBearer.status === 401, `HTTP ${badBearer.status}`);
  const badCookie = await http("GET", "/api/auth/session", { jar: { ph_session: "forged.value" } });
  check("D4", "forged session cookie -> unauthenticated", badCookie.status === 200 && badCookie.json?.authenticated === false, `HTTP ${badCookie.status}`);
}

async function validation() {
  begin("E. Input validation on public endpoints");
  const login = (o) => http("POST", "/api/auth/login", o);
  const cases = [
    ["E1", "malformed JSON -> 400", { rawBody: "{bad" }, 400],
    ["E2", "JSON `null` body -> 400 (not a 500)", { rawBody: "null" }, 400],
    ["E3", "JSON array body -> 400", { rawBody: "[]" }, 400],
    ["E4", "missing fields -> 400", { json: {} }, 400],
    ["E5", "`identifier` instead of `username` -> 400", { json: { identifier: "x", password: "y" } }, 400],
    ["E6", "NoSQL operator objects -> 400", { json: { username: { $ne: null }, password: { $gt: "" } } }, 400],
    ["E7", "oversized body -> 413", { json: { username: "x", password: "y".repeat(20_000) } }, 413],
  ];
  for (const [id, title, opts, expected] of cases) {
    const r = await login(opts);
    check(id, `login: ${title}`, r.status === expected && typeof r.json?.error === "string" && !/at \w+\s*\(|node_modules/.test(r.text),
      `HTTP ${r.status} ${r.text.slice(0, 120)}`, id === "E2" || id === "E3" ? "hardening" : "critical");
  }
  const pub = await http("POST", "/api/public/applications", { json: {} });
  // A live deployment normally has no OPEN application window, in which case the
  // documented answer is 404 (the form is not accepting submissions) and it is
  // returned BEFORE body validation; 400 is the answer when a window is open.
  check("E8", "public application POST is refused (400 missing fields, or 404 while closed)", pub.status === 400 || pub.status === 404, `HTTP ${pub.status} ${pub.json?.code ?? ""}`);
}

async function publicApplications() {
  begin("F. Public applications contract");
  const list = await http("GET", "/api/public/applications");
  const dto = list.json;
  const objectDto = typeof dto === "object" && dto !== null && !Array.isArray(dto);
  const opensAtValid = dto?.opensAt === null || typeof dto?.opensAt === "string";
  const formValid = dto?.form === null || (dto?.form && typeof dto.form === "object" && !Array.isArray(dto.form)
    && typeof dto.form.id === "string" && typeof dto.form.historyKey === "string"
    && typeof dto.form.versionLabel === "string" && typeof dto.form.title === "string"
    && typeof dto.form.description === "string" && Array.isArray(dto.form.questions)
    && dto.form.settings && typeof dto.form.settings === "object" && !Array.isArray(dto.form.settings));
  check("F1", "GET /api/public/applications matches { open, closedMessage, opensAt, form }",
    list.status === 200 && objectDto && typeof dto.open === "boolean" && typeof dto.closedMessage === "string"
      && opensAtValid && Object.hasOwn(dto, "form") && formValid,
    `HTTP ${list.status}; received keys=${Object.keys(dto ?? {}).join(",") || "none"}`);
  check("F2", "CORS headers present for the frontend origin", credentialedOk(list), `ACAO=${list.h("access-control-allow-origin")}`);
  record("F3", "public application state", "INFO", `open=${dto?.open} form=${dto?.form?.id ?? "none"}`, "info");
  check("F4", "the published form uses the complete frontend question/settings DTO",
    dto?.form === null || formValid, "form is missing required contract fields");
}

async function discord() {
  begin("G. Discord OAuth (external dependency)");
  const r = await http("GET", "/api/auth/discord?returnTo=/", { origin: null });
  if (r.status === 503) {
    check("G1", "unconfigured Discord OAuth is 503 service_unavailable", r.json?.code === "service_unavailable" && !r.h("location"), r.text.slice(0, 100));
    record("G2", "Discord login", "INFO", "NOT configured on this deployment (DISCORD_CLIENT_ID/SECRET missing) — external dependency", "info");
  } else {
    const loc = r.h("location") || "";
    check("G1", "configured Discord OAuth redirects to discord.com with a signed state", r.status === 302 && loc.startsWith("https://discord.com/") && loc.includes("state="), `HTTP ${r.status} Location=${loc.slice(0, 60)}`);
  }
}

async function rateLimitBurst() {
  begin("H. Rate limiting (disposable environments only)");
  if (!E2E) {
    record("H1", "login rate limit burst", "SKIP", "only runs with LIVE_E2E=1 so production accounts are never locked out", "info");
    return;
  }
  const ip = "10.99.99.99";
  let last;
  let limited = 0;
  for (let i = 0; i < 24; i++) {
    last = await http("POST", "/api/auth/login", {
      headers: { "X-Forwarded-For": ip },
      localIp: false,
      json: { username: `burst-${i}`, password: "not-a-real-password-123" },
    });
    if (last.status === 429) limited++;
  }
  check("H1", "login from one IP is throttled with 429 after 20 attempts", limited >= 3 && last.status === 429, `429s=${limited}`);
  check("H2", "429 carries Retry-After and the JSON error contract", Number(last.h("retry-after")) > 0 && last.json?.code === "rate_limited", `Retry-After=${last.h("retry-after")}`);
  check("H3", "429 carries CORS headers (frontend can read it)", credentialedOk(last), `ACAO=${last.h("access-control-allow-origin")}`);
}

/* ----------------------------- authenticated flow ----------------------- */

async function authenticated() {
  begin("I. Authenticated sequence");
  if (!USERNAME || !PASSWORD) {
    record("I0", "authenticated checks", "SKIP", "LIVE_USERNAME / LIVE_PASSWORD not provided (use env vars or CI secrets)", "info");
    return;
  }
  const jar = {};
  let password = PASSWORD;
  let login = await http("POST", "/api/auth/login", { json: { username: USERNAME, password } });
  if (!check("I1", "login with provided credentials -> 200", login.status === 200, `HTTP ${login.status} ${login.json?.error ?? ""}`)) return;
  absorb(jar, login.setCookies);
  let csrf = login.json.csrfToken;
  check("I2", "login response exposes { user, csrfToken, absoluteExpiresAt } and CORS headers",
    Boolean((login.json.mustChangePassword
      ? login.json.user?.mustChangePassword === true && login.json.user?.id && Object.keys(login.json.user).sort().join(",") === "accountStatus,id,mustChangePassword,rank,tokenVersion"
      : login.json.user?.username === USERNAME.toLowerCase()) && csrf && Number.isFinite(Date.parse(login.json.absoluteExpiresAt))) && credentialedOk(login), "missing fields or CORS");

  // ---- cookie attributes (what the browser will accept) ----
  const session = login.setCookies.map(cookieAttrs).find((c) => c.name === "ph_session");
  const csrfC = login.setCookies.map(cookieAttrs).find((c) => c.name === "ph_csrf");
  check("I3", "ph_session cookie is HttpOnly", Boolean(session?.httponly), JSON.stringify(session ?? {}).replace(/"value":"[^"]*"/, ""));
  check("I4", "ph_csrf cookie is readable by JS (not HttpOnly)", Boolean(csrfC) && !csrfC.httponly, "csrf cookie missing or HttpOnly");
  check("I5", `cookies are Secure${IS_HTTPS ? "" : " (not required on http)"}`, !IS_HTTPS || (Boolean(session?.secure) && Boolean(csrfC?.secure)), "missing Secure");
  check("I6", `cookies use SameSite=${EXPECT_SAMESITE}`, (session?.samesite || "").toLowerCase() === EXPECT_SAMESITE && (csrfC?.samesite || "").toLowerCase() === EXPECT_SAMESITE,
    `session=${session?.samesite} csrf=${csrfC?.samesite} (cross-site frontends REQUIRE None; set COOKIE_SAMESITE=none)`);
  check("I7", "cookies are path-scoped to / with a bounded Max-Age (<= 12h)", session?.path === "/" && Number(session?.["max-age"]) > 0 && Number(session?.["max-age"]) <= 43200, `path=${session?.path} max-age=${session?.["max-age"]}`);

  // ---- mustChangePassword gate ----
  if (login.json.mustChangePassword === true) {
    const gated = await http("GET", "/api/staff", { jar });
    check("I8", "account holds a temporary password: portal APIs are refused (403 password_change_required)", gated.status === 403 && gated.json?.code === "password_change_required", `HTTP ${gated.status} ${gated.text.slice(0, 100)}`);
    const ownSession = await http("GET", "/api/auth/session", { jar });
    check("I9", "...but GET /api/auth/session still works and reports mustChangePassword", ownSession.status === 200 && ownSession.json?.mustChangePassword === true, `HTTP ${ownSession.status}`);
    if (!E2E || !process.env.LIVE_NEW_PASSWORD) {
      record("I10", "remaining authenticated checks", "SKIP", "account must change its password first; the script never rotates a real account's password (use a normal account, or LIVE_E2E=1 on a disposable one)", "info");
      await http("POST", "/api/auth/logout", { jar, csrf });
      return;
    }
    const newPw = process.env.LIVE_NEW_PASSWORD;
    const change = await http("POST", "/api/auth/password", { jar, csrf, json: { current: password, next: newPw } });
    check("I10", "POST /api/auth/password accepts the contract body and confirms success", change.status === 200 && change.json?.ok === true, `HTTP ${change.status} ${change.text.slice(0, 100)}`);
    const stale = await http("GET", "/api/auth/session", { jar });
    check("I11", "the pre-rotation session no longer authenticates", stale.status === 401 && stale.json?.code === "token_version", JSON.stringify(stale.json).slice(0, 80));
    password = newPw;
    for (const k of Object.keys(jar)) delete jar[k];
    login = await http("POST", "/api/auth/login", { json: { username: USERNAME, password } });
    if (!check("I12", "re-login with the new password -> 200, mustChangePassword=false", login.status === 200 && login.json?.mustChangePassword === false, `HTTP ${login.status}`)) return;
    absorb(jar, login.setCookies);
    csrf = login.json.csrfToken;
  }

  // ---- identity ----
  const me = await http("GET", "/api/auth/session", { jar });
  check("I13", "GET /api/auth/session with the cookie jar -> authenticated user", me.json?.authenticated === true && me.json?.user?.username === USERNAME.toLowerCase(), `HTTP ${me.status} authenticated=${me.json?.authenticated}`);
  // ---- CSRF recovery: a cross-site SPA cannot read the API's ph_csrf cookie ----
  const restored = me.json?.csrfToken;
  check("I13b", "GET /api/auth/session returns the CSRF token (cross-site JS cannot read the ph_csrf cookie, so a page reload would otherwise lose it)",
    typeof restored === "string" && restored === jar.ph_csrf, `csrfToken is ${typeof restored}${typeof restored === "string" ? " but differs from the cookie" : ""}`, "hardening");
  if (typeof restored === "string") {
    const reissued = await http("GET", "/api/auth/session", { jar: { ph_session: jar.ph_session } });
    const minted = {};
    absorb(minted, reissued.setCookies);
    const mintedAttrs = reissued.setCookies.map(cookieAttrs).find((c) => c.name === "ph_csrf");
    check("I13c", "...and a missing ph_csrf cookie is re-issued (readable by JS) so the very next mutation works",
      typeof reissued.json?.csrfToken === "string" && minted.ph_csrf === reissued.json.csrfToken && Boolean(mintedAttrs) && !mintedAttrs.httponly,
      `status=${reissued.status} csrfToken=${typeof reissued.json?.csrfToken} setCookie=${reissued.setCookies.length}`, "hardening");
  }
  const perms = me.json?.permissions ?? [];
  record("I14", "identity", "INFO", `rank=${me.json?.rank} permissions=${perms.length} idleExpiresAt=${me.json?.session?.idleExpiresAt}`, "info");
  check("I15", "session/user payload never leaks password material or bearer tokens", !containsSecretField(me.json) && ![password, jar.ph_session].some(secret => secret && me.text.includes(secret)), "secret field in payload");

  // ---- authorised reads ----
  const readFailures = [];
  const readNotes = [];
  for (const p of ["/api/dashboard/summary", "/api/staff", "/api/announcements", "/api/documents", "/api/notifications", "/api/settings", "/api/permissions/effective", "/api/auth/sessions", "/api/teams", "/api/calendar-events", "/api/requests"]) {
    const r = await http("GET", p, { jar });
    readNotes.push(`${p}=${r.status}`);
    if (r.status >= 500 || r.status === 401) readFailures.push(`${p}:${r.status}`);
    else if (r.status === 200 && !credentialedOk(r)) readFailures.push(`${p}:no-cors`);
  }
  check("I16", "authorised reads succeed or are cleanly 403 (never 401/5xx) and carry CORS", readFailures.length === 0, readFailures.join(", "));
  record("I17", "read statuses", "INFO", readNotes.join(" "), "info");

  // ---- CSRF ----
  const noCsrf = await http("POST", "/api/auth/session/renew", { jar, requestedWith: false });
  check("I18", "cookie-authenticated mutation without CSRF token or X-Requested-With -> 403",
    noCsrf.status === 403, `HTTP ${noCsrf.status} ${noCsrf.text.slice(0, 100)}`);
  const headerOnly = await http("POST", "/api/auth/session/renew", { jar });
  if (check("I18b", "frontend-compatible X-Requested-With fallback works when a cross-site CSRF cookie is unreadable",
    headerOnly.status === 200 && typeof headerOnly.json?.csrfToken === "string", `HTTP ${headerOnly.status}`)) {
    absorb(jar, headerOnly.setCookies);
    csrf = headerOnly.json.csrfToken;
  }
  const wrongCsrf = await http("POST", "/api/auth/session/renew", { jar, csrf: "wrong-token" });
  check("I19", "a supplied but incorrect X-CSRF-Token -> 403", wrongCsrf.status === 403, `HTTP ${wrongCsrf.status}`);
  const evilMutation = await http("POST", "/api/auth/session/renew", { jar, csrf, origin: EVIL });
  check("I20", "mutation from a disallowed Origin (valid cookie + CSRF) -> 403", evilMutation.status === 403, `HTTP ${evilMutation.status}`);

  // ---- authorization: not a permission this account has ----
  const rank = me.json?.rank;
  if (rank && rank !== "owner") {
    const ownerOnly = await http("PUT", "/api/permissions", { jar, csrf, json: { scope: "rank", subject: "junior_mod", permission: "view:staff", effect: "allow" } });
    check("I21", "owner-only operation is refused for a non-owner (403)", ownerOnly.status === 403, `HTTP ${ownerOnly.status}`);
  } else {
    record("I21", "owner-only refusal", "SKIP", "account is the owner (covered by integration tests per rank)", "info");
  }

  // ---- reversible mutation + persistence ----
  if (!MUTATE) {
    record("I22", "write -> persist -> re-read", "SKIP", "set LIVE_MUTATE=1 to run one reversible settings round trip", "info");
  } else {
    const before = await http("GET", "/api/settings", { jar });
    const original = before.json?.notifications?.announcements;
    const toggled = !original;
    const put = await http("PUT", "/api/settings", { jar, csrf, json: { notifications: { announcements: toggled } } });
    check("I22", "supported notification setting can be updated", before.status === 200 && typeof original === "boolean" && put.status === 200 && put.json?.ok === true);
    const after = await http("GET", "/api/settings", { jar });
    check("I23", "re-read shows the persisted change", after.status === 200 && after.json?.notifications?.announcements === toggled);
    if (E2E) {
      check("I24", "partial update leaves unrelated settings untouched", after.status === 200 && JSON.stringify(after.json?.appearance) === JSON.stringify(before.json?.appearance) && after.json?.language === before.json?.language);
    }
    const restore = await http("PUT", "/api/settings", { jar, csrf, json: { notifications: { announcements: original } } });
    const final = await http("GET", "/api/settings", { jar });
    check("I25", "original notification settings restored", restore.status === 200 && final.status === 200 && JSON.stringify(final.json?.notifications) === JSON.stringify(before.json?.notifications));
  }

  // ---- renew ----
  const renew = await http("POST", "/api/auth/session/renew", { jar, csrf });
  if (check("I26", "POST /api/auth/session/renew issues a fresh token + CSRF", renew.status === 200 && Boolean(renew.json?.csrfToken), `HTTP ${renew.status}`)) {
    absorb(jar, renew.setCookies);
    csrf = renew.json.csrfToken;
    const stillIn = await http("GET", "/api/auth/session", { jar });
    check("I27", "renewed cookies keep the session alive", stillIn.json?.authenticated === true, "session lost after renew");
  }

  // ---- logout + replay ----
  const oldJar = { ...jar };
  const oldBearer = login.json.accessToken;
  const logout = await http("POST", "/api/auth/logout", { jar, csrf });
  check("I28", "POST /api/auth/logout -> 200", logout.status === 200 && credentialedOk(logout), `HTTP ${logout.status}`);
  const cleared = logout.setCookies.map(cookieAttrs);
  check("I29", "logout expires both cookies (Max-Age=0)", ["ph_session", "ph_csrf"].every((n) => cleared.some((c) => c.name === n && Number(c["max-age"]) === 0)), JSON.stringify(cleared.map((c) => c.name)));
  const replay = await http("GET", "/api/auth/session", { jar: oldJar });
  check("I30", "replaying the pre-logout cookies is unauthenticated (server-side revocation)", replay.json?.authenticated === false, JSON.stringify(replay.json).slice(0, 80));
  const replayProtected = await http("GET", "/api/staff", { jar: oldJar });
  check("I31", "replayed cookies are refused on protected routes (401)", replayProtected.status === 401, `HTTP ${replayProtected.status}`);
  if (oldBearer) {
    const replayBearer = await http("GET", "/api/staff", { bearer: oldBearer, origin: null });
    check("I32", "replaying the pre-logout Bearer token is refused (401)", replayBearer.status === 401, `HTTP ${replayBearer.status}`);
  }

  // ---- "remember me" off: browser-session cookies ----
  const short = await http("POST", "/api/auth/login", { json: { username: USERNAME, password, remember: false } });
  if (short.status === 200) {
    const attrs = short.setCookies.map(cookieAttrs);
    check("I33", "login with remember:false issues browser-session cookies (no Max-Age) that die with the browser",
      attrs.length === 2 && attrs.every((c) => c["max-age"] === undefined && c.expires === undefined),
      JSON.stringify(attrs.map((c) => ({ cookie: c.name, maxAge: c["max-age"] }))), "hardening");
    const jar2 = {};
    absorb(jar2, short.setCookies);
    await http("POST", "/api/auth/logout", { jar: jar2, csrf: short.json.csrfToken });
  } else {
    record("I33", "login with remember:false", "SKIP", `HTTP ${short.status} (rate limited or account state changed)`, "info");
  }
}

/* ---------------------------------- main -------------------------------- */

function writeReports() {
  const counts = { PASS: 0, FAIL: 0, SKIP: 0, INFO: 0 };
  for (const r of results) counts[r.status]++;
  const failedCritical = results.filter((r) => r.status === "FAIL" && r.severity === "critical");
  const failedHardening = results.filter((r) => r.status === "FAIL" && r.severity !== "critical");
  const summary = { ...counts, failedCritical: failedCritical.length, failedHardening: failedHardening.length };
  writeFileSync(REPORT_JSON, JSON.stringify({ baseUrl: BASE, frontendOrigin: ORIGIN, authenticated: Boolean(USERNAME && PASSWORD), mutate: MUTATE, startedAt, finishedAt: new Date().toISOString(), summary, results }, null, 2));
  const lines = [
    `# Live verification — ${BASE}`,
    "",
    `Frontend origin under test: \`${ORIGIN}\`  `,
    `Authenticated sequence: ${USERNAME && PASSWORD ? "yes" : "no (no credentials supplied)"}  `,
    `Result: **${counts.PASS} passed, ${counts.FAIL} failed (${failedCritical.length} critical, ${failedHardening.length} hardening), ${counts.SKIP} skipped, ${counts.INFO} info**`,
    "",
    "| id | section | check | result | detail |",
    "|---|---|---|---|---|",
    ...results.map((r) => `| ${r.id} | ${r.section.split(".")[0]} | ${r.title.replace(/\|/g, "\\|")} | ${r.status}${r.status === "FAIL" && r.severity !== "critical" ? " (hardening)" : ""} | ${String(r.detail).replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 200)} |`),
    "",
  ];
  writeFileSync(REPORT_MD, lines.join("\n"));
  return { counts, failedCritical, failedHardening };
}

const startedAt = new Date().toISOString();
console.log(`Verifying ${BASE}\nFrontend origin: ${ORIGIN}\nAuthenticated sequence: ${USERNAME && PASSWORD ? "yes" : "no"}  mutation: ${MUTATE ? "yes" : "no"}  e2e: ${E2E ? "yes" : "no"}`);

try {
  await deploymentAndHealth();
  await corsChecks();
  await cookieConfiguration();
  await responseHardening();
  await unavailableRoutes();
  await unauthenticatedProtection();
  await validation();
  await publicApplications();
  await discord();
  await rateLimitBurst();
  await authenticated();
} catch (err) {
  record("X0", "verification aborted by an unexpected error", "FAIL", err instanceof Error ? err.message : String(err));
}

const { counts, failedCritical, failedHardening } = writeReports();
console.log(`\n=== ${counts.PASS} passed, ${counts.FAIL} failed (${failedCritical.length} critical, ${failedHardening.length} hardening), ${counts.SKIP} skipped, ${counts.INFO} info ===`);
for (const r of [...failedCritical, ...failedHardening]) console.log(`  FAIL ${r.id} ${r.title} — ${r.detail}`);
console.log(`Reports: ${REPORT_JSON}, ${REPORT_MD}`);
process.exit(failedCritical.length > 0 || (STRICT && failedHardening.length > 0) ? 1 : 0);
