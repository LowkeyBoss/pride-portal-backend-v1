#!/usr/bin/env node
/**
 * REAL-BROWSER verification (Chrome via Playwright) of the cross-site flow the
 * production frontend depends on: CORS + preflight, credentialed cookies
 * (SameSite=None; Secure), the cross-origin CSRF transport, page-reload recovery,
 * "remember me", and what a hostile origin can and cannot do.
 *
 * Why this exists: Node's fetch (scripts/live-verify.mjs) does not enforce CORS,
 * SameSite, preflight rules or redirect restrictions — a browser does, and the
 * reported bug was a browser-enforced one.
 *
 * Topology (two different SITES, like staff-portal-dev-v1.vercel.app calling
 * pride-portal-backend-v1-eta.vercel.app):
 *     page  http://localhost:4000   <- listed in the API's CORS_ORIGINS
 *     page  http://localhost:4001   <- NOT listed (a hostile origin)
 *     API   http://127.0.0.1:3000   (`localhost` and `127.0.0.1` are different sites)
 *
 * Environment
 *   API_URL                 default http://127.0.0.1:3000
 *   BROWSER_USERNAME        account to sign in with (a freshly seeded owner)
 *   BROWSER_PASSWORD        its initial (temporary) password
 *   BROWSER_NEW_PASSWORD    password to rotate to (the account must change it)
 *   REPORT_JSON / REPORT_MD report paths
 * The API must run with COOKIE_SAMESITE=none and CORS_ORIGINS=http://localhost:4000.
 * NEVER point this at production: it changes the account's password.
 */
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

import { localTestOrigin } from "./local-test-origin.mjs";
const API = localTestOrigin(process.env.API_URL || "http://127.0.0.1:3000");
const USERNAME = process.env.BROWSER_USERNAME || "";
const PASSWORD = process.env.BROWSER_PASSWORD || "";
const NEW_PASSWORD = process.env.BROWSER_NEW_PASSWORD || "";
const REPORT_JSON = process.env.REPORT_JSON || "browser-e2e-report.json";
const REPORT_MD = process.env.REPORT_MD || "browser-e2e-report.md";
const ALLOWED = "http://localhost:4000";
const FOREIGN = "http://localhost:4001";

if (!USERNAME || !PASSWORD || !NEW_PASSWORD) {
  console.error("BROWSER_USERNAME, BROWSER_PASSWORD and BROWSER_NEW_PASSWORD are required.");
  process.exit(2);
}

/* ------------------------------- reporting ------------------------------ */

const results = [];
function record(id, title, status) {
  // Keep status evidence, never upstream bodies, cookie jars or browser diagnostics.
  results.push({ id, title, status, detail: "" });
  console.log(`[${status}] ${id} ${title}`);
}
const check = (id, title, ok, detail = "") => {
  record(id, title, ok ? "PASS" : "FAIL", ok ? "" : detail);
  return ok;
};

/* ------------------------------ page servers ----------------------------- */

function servePage(port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((_req, res) => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end("<!doctype html><title>frontend simulator</title><p>frontend simulator</p>");
    });
    server.once("error", reject);
    server.listen(port, () => resolve(server));
  });
}

/* ------------------------------ browser helpers -------------------------- */

/** fetch() executed INSIDE the page, so the browser enforces CORS exactly as it would for the real frontend. */
function apiFetch(page, method, path, { json, csrf, headers, requestedWith = true } = {}) {
  return page.evaluate(
    async ({ API, method, path, json, csrf, headers, requestedWith }) => {
      try {
        const h = { ...(headers || {}) };
        if (json !== undefined) h["Content-Type"] = "application/json";
        if (csrf) h["X-CSRF-Token"] = csrf;
        if (requestedWith) h["X-Requested-With"] = "XMLHttpRequest";
        const res = await fetch(API + path, {
          method,
          credentials: "include",
          headers: h,
          body: json !== undefined ? JSON.stringify(json) : undefined,
        });
        const text = await res.text();
        let body;
        try {
          body = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        return { ok: true, status: res.status, body, redirected: res.redirected };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
    { API, method, path, json, csrf, headers, requestedWith },
  );
}

/**
 * The API's cookies as Chrome stores them. Deliberately NOT context.cookies(API):
 * Playwright hides Secure cookies from an http:// URL, so that call would return
 * an empty list here (and make "the cookie is gone" checks pass vacuously).
 */
const apiHost = new URL(API).hostname;
const apiCookies = async (context) => (await context.cookies()).filter((c) => c.domain.replace(/^\./, "") === apiHost);
const byName = (cookies, name) => cookies.find((c) => c.name === name);

/**
 * A PERSISTENT profile, like a normal Chrome window. (Playwright's default
 * contexts behave like Incognito, where Chrome blocks third-party cookies by
 * default — that would test the browser mode, not this backend.)
 */
async function launchContext() {
  const userDataDir = mkdtempSync(path.join(os.tmpdir(), "browser-e2e-profile-"));
  for (const opts of [{ channel: "chrome" }, {}]) {
    try {
      const context = await chromium.launchPersistentContext(userDataDir, { headless: true, ...opts });
      return { context, userDataDir };
    } catch (err) {
      console.log(`  (could not launch ${opts.channel ?? "bundled chromium"}: ${String(err).split("\n")[0]})`);
    }
  }
  throw new Error("No Chrome/Chromium available to Playwright.");
}

/* ----------------------------------- run -------------------------------- */

const servers = [await servePage(4000), await servePage(4001)];
const { context, userDataDir } = await launchContext();
console.log(`API: ${API}\nAllowed page origin: ${ALLOWED}\nHostile page origin: ${FOREIGN}`);

try {
  const page = context.pages()[0] ?? (await context.newPage());
  page.setDefaultTimeout(30_000);
  await page.goto(ALLOWED);
  console.log(`Browser: ${await page.evaluate(() => navigator.userAgent)}`);

  console.log("\n## K. Logged-out basics, from the allowed origin");
  const anon = await apiFetch(page, "GET", "/api/auth/session");
  check("K1", "GET /api/auth/session is readable cross-site and says { authenticated:false }",
    anon.ok && anon.status === 200 && anon.body?.authenticated === false, JSON.stringify(anon));

  const wrong = await apiFetch(page, "POST", "/api/auth/login", { json: { username: USERNAME, password: "definitely-wrong-password" } });
  check("K2", "login preflight succeeds and the 401 body is readable by the page (not an opaque CORS failure)",
    wrong.ok && wrong.status === 401 && ["invalid_credentials", "unauthorized"].includes(wrong.body?.code), JSON.stringify(wrong));

  const nope = await apiFetch(page, "GET", "/api/definitely-not-a-route");
  check("K3", "an unknown API route is a readable JSON 404 (it used to surface as a CORS error)",
    nope.ok && nope.status === 404 && nope.body?.code === "not_found", JSON.stringify(nope));
  const wrongMethod = await apiFetch(page, "PUT", "/api/auth/session", { json: {} });
  check("K4", "a wrong HTTP method is a readable 405 (framework responses carry CORS headers)",
    wrongMethod.ok && wrongMethod.status === 405, JSON.stringify(wrongMethod));
  const slash = await apiFetch(page, "GET", "/api/auth/session/");
  check("K5", "a trailing-slash URL is served directly, not redirected (a redirect would break a CORS preflight)",
    slash.ok && slash.status === 200 && slash.redirected === false, JSON.stringify(slash));
  const doubleSlash = await apiFetch(page, "GET", "//api/auth/session");
  record("K6", "double-slash URL ('//api/...', e.g. NEXT_PUBLIC_API_URL ending in '/')", "INFO",
    doubleSlash.ok ? `served, status ${doubleSlash.status}` : `BLOCKED by the browser (${doubleSlash.error}) — Next.js redirects '//' paths itself; the frontend must not emit '//api'`);

  console.log("\n## L. First sign-in: temporary password, then rotation");
  const first = await apiFetch(page, "POST", "/api/auth/login", { json: { username: USERNAME, password: PASSWORD } });
  if (!check("L1", "login succeeds cross-site", first.ok && first.status === 200 && typeof first.body?.csrfToken === "string", JSON.stringify(first))) {
    throw new Error("cannot continue without a login");
  }
  check("L2", "the freshly provisioned account is flagged mustChangePassword", first.body.mustChangePassword === true, JSON.stringify(first.body).slice(0, 120));
  let cookies = await apiCookies(context);
  const session = byName(cookies, "ph_session");
  const csrfCookie = byName(cookies, "ph_csrf");
  check("L3", "Chrome ACCEPTED the cross-site cookies: ph_session (HttpOnly, Secure, SameSite=None) and ph_csrf (JS-readable)",
    Boolean(session && csrfCookie) && session.httpOnly && session.secure && session.sameSite === "None" && !csrfCookie.httpOnly && csrfCookie.sameSite === "None",
    JSON.stringify(cookies.map((c) => ({ n: c.name, httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite }))));
  const gated = await apiFetch(page, "GET", "/api/staff");
  check("L4", "a temporary password gates the portal (403 password_change_required), readable by the page",
    gated.ok && gated.status === 403 && gated.body?.code === "password_change_required", JSON.stringify(gated));

  const noCsrf = await apiFetch(page, "POST", "/api/auth/password", {
    json: { current: PASSWORD, next: NEW_PASSWORD },
    requestedWith: false,
  });
  check("L5", "password change without CSRF token or X-Requested-With is refused (403)", noCsrf.ok && noCsrf.status === 403, JSON.stringify(noCsrf));
  const changed = await apiFetch(page, "POST", "/api/auth/password", {
    json: { current: PASSWORD, next: NEW_PASSWORD },
    csrf: first.body.csrfToken,
  });
  check("L6", "password change with the CSRF token succeeds", changed.ok && changed.status === 200, JSON.stringify(changed));

  console.log("\n## M. Normal session, CSRF, reload recovery");
  const login = await apiFetch(page, "POST", "/api/auth/login", { json: { username: USERNAME, password: NEW_PASSWORD, remember: true } });
  check("M1", "re-login with the new password", login.ok && login.status === 200 && login.body?.mustChangePassword === false, JSON.stringify(login));
  cookies = await apiCookies(context);
  const persistent = byName(cookies, "ph_session");
  check("M2", "remember:true -> a persistent cookie (has an expiry within 12h)",
    Boolean(persistent) && persistent.expires > Date.now() / 1000 && persistent.expires <= Date.now() / 1000 + 12 * 3600 + 60,
    `expires=${persistent?.expires}`);

  const me = await apiFetch(page, "GET", "/api/auth/session");
  const jsCsrf = login.body.csrfToken;
  check("M3", "GET /api/auth/session returns the user, permissions and the CSRF token",
    me.ok && me.body?.authenticated === true && me.body?.user?.username === USERNAME.toLowerCase() && me.body?.csrfToken === jsCsrf, JSON.stringify(me).slice(0, 200));

  const bad = await apiFetch(page, "PUT", "/api/settings", { json: { language: "fr" }, csrf: "not-the-token" });
  check("M4", "a supplied but incorrect CSRF token is refused (403)", bad.ok && bad.status === 403, JSON.stringify(bad));
  const headerOnly = await apiFetch(page, "PUT", "/api/settings", { json: { language: "fr" } });
  check("M5", "the frontend's allowlisted X-Requested-With transport works when its cross-site CSRF cookie is unreadable",
    headerOnly.ok && headerOnly.status === 200 && headerOnly.body?.ok === true, JSON.stringify(headerOnly));
  const good = await apiFetch(page, "PUT", "/api/settings", { json: { language: "fr" }, csrf: jsCsrf });
  check("M6", "a matching double-submit CSRF token also succeeds", good.ok && good.status === 200, JSON.stringify(good));
  const reread = await apiFetch(page, "GET", "/api/settings");
  check("M7", "the change persisted (re-read)", reread.ok && reread.body?.language === "fr", JSON.stringify(reread).slice(0, 160));

  // ---- the reload: all in-memory JS state is gone; only cookies remain ----
  await page.reload();
  const afterReload = await apiFetch(page, "GET", "/api/auth/session");
  check("M8", "after a page reload the session is still recognised", afterReload.ok && afterReload.body?.authenticated === true, JSON.stringify(afterReload).slice(0, 160));
  const recovered = afterReload.body?.csrfToken;
  check("M9", "...and the CSRF token is recoverable from GET /api/auth/session (JS on another site cannot read the cookie)",
    typeof recovered === "string" && recovered.length >= 16, `csrfToken=${typeof recovered}`);
  const afterReloadWrite = await apiFetch(page, "PUT", "/api/settings", { json: { language: "de" }, csrf: recovered });
  check("M10", "...and that recovered token authorises a mutation", afterReloadWrite.ok && afterReloadWrite.status === 200, JSON.stringify(afterReloadWrite));
  const renewed = await apiFetch(page, "POST", "/api/auth/session/renew", { csrf: recovered });
  check("M11", "session renew works with the recovered token", renewed.ok && renewed.status === 200 && typeof renewed.body?.csrfToken === "string", JSON.stringify(renewed).slice(0, 160));
  const afterRenewToken = renewed.body?.csrfToken;

  console.log("\n## N. A hostile origin");
  const evil = await context.newPage();
  evil.setDefaultTimeout(30_000);
  await evil.goto(FOREIGN);
  const evilRead = await apiFetch(evil, "GET", "/api/auth/session");
  check("N1", "a non-allow-listed origin cannot READ the session response (browser blocks it)", evilRead.ok === false, JSON.stringify(evilRead));
  const evilLogin = await apiFetch(evil, "POST", "/api/auth/login", { json: { username: USERNAME, password: NEW_PASSWORD } });
  check("N2", "its JSON login is stopped at the preflight", evilLogin.ok === false, JSON.stringify(evilLogin));
  // A "simple" cross-site POST needs no preflight, so the request IS sent with the victim's cookies.
  const evilLogout = await apiFetch(evil, "POST", "/api/auth/logout");
  check("N3", "its cross-site logout response is unreadable", evilLogout.ok === false, JSON.stringify(evilLogout));
  const stillIn = await apiFetch(page, "GET", "/api/auth/session");
  check("N4", "...and the server refused it: the victim's session was NOT revoked", stillIn.ok && stillIn.body?.authenticated === true, JSON.stringify(stillIn).slice(0, 160));
  const stolen = await apiFetch(evil, "PUT", "/api/settings", { json: { language: "ru" }, csrf: afterRenewToken });
  check("N5", "even with a valid CSRF token a hostile origin cannot mutate", stolen.ok === false, JSON.stringify(stolen));
  const unchanged = await apiFetch(page, "GET", "/api/settings");
  check("N6", "the victim's data is untouched", unchanged.ok && unchanged.body?.language === "de", JSON.stringify(unchanged).slice(0, 160));
  await evil.close();

  console.log("\n## O. Remember me off, logout");
  const logout1 = await apiFetch(page, "POST", "/api/auth/logout", { csrf: afterRenewToken });
  check("O1", "logout succeeds", logout1.ok && logout1.status === 200, JSON.stringify(logout1));
  cookies = await apiCookies(context);
  check("O2", "Chrome removed both cookies (and the cookie jar was readable before: see L3)", !byName(cookies, "ph_session") && !byName(cookies, "ph_csrf"), JSON.stringify(cookies.map((c) => c.name)));
  const loggedOut = await apiFetch(page, "GET", "/api/auth/session");
  check("O3", "the session is gone", loggedOut.ok && loggedOut.body?.authenticated === false, JSON.stringify(loggedOut));

  const short = await apiFetch(page, "POST", "/api/auth/login", { json: { username: USERNAME, password: NEW_PASSWORD, remember: false } });
  check("O4", "login with remember:false", short.ok && short.status === 200, JSON.stringify(short));
  cookies = await apiCookies(context);
  const sessionOnly = byName(cookies, "ph_session");
  check("O5", "remember:false -> browser-SESSION cookies (no expiry: gone when Chrome closes)",
    Boolean(sessionOnly) && sessionOnly.expires === -1 && byName(cookies, "ph_csrf")?.expires === -1,
    JSON.stringify(cookies.map((c) => ({ n: c.name, expires: c.expires }))));
  const shortMe = await apiFetch(page, "GET", "/api/auth/session");
  check("O6", "...and it is a normal working session", shortMe.ok && shortMe.body?.authenticated === true, JSON.stringify(shortMe).slice(0, 120));
  await apiFetch(page, "POST", "/api/auth/logout", { csrf: short.body?.csrfToken });
} catch (err) {
  record("X0", "browser run aborted", "FAIL", String(err?.stack || err).split("\n").slice(0, 4).join(" | "));
} finally {
  await context.close().catch(() => {});
  for (const server of servers) server.close();
  rmSync(userDataDir, { recursive: true, force: true });
}

/* ---------------------------------- report ------------------------------ */

const failed = results.filter((r) => r.status === "FAIL");
const passed = results.filter((r) => r.status === "PASS").length;
console.log(`\n=== ${passed} passed, ${failed.length} failed, ${results.filter((r) => r.status === "INFO").length} info ===`);
console.log(`::notice::Chrome browser assertions: ${passed} passed, ${failed.length} failed, ${results.filter((r) => r.status === "INFO").length} info`);
for (const f of failed) console.log(`  FAIL ${f.id} ${f.title} — ${f.detail}`);

writeFileSync(REPORT_JSON, JSON.stringify({ api: API, allowed: ALLOWED, hostile: FOREIGN, results }, null, 2));
writeFileSync(
  REPORT_MD,
  [
    "# Real-browser E2E (Chrome)",
    "",
    `API \`${API}\` — page origin \`${ALLOWED}\` (allowed), \`${FOREIGN}\` (hostile)`,
    "",
    "| id | result | check |",
    "| --- | --- | --- |",
    ...results.map((r) => `| ${r.id} | ${r.status} | ${r.title}${r.detail && r.status !== "PASS" ? ` — ${r.detail.replace(/\|/g, "\\|")}` : ""} |`),
    "",
    `**${passed} passed, ${failed.length} failed**`,
  ].join("\n"),
);
process.exit(failed.length ? 1 : 0);
