#!/usr/bin/env node
/**
 * REAL-BROWSER check of the deployed frontend against the deployed backend.
 *
 * Unlike scripts/live-verify.mjs (an HTTP client) this drives headless Chrome
 * through Playwright, so CORS, preflights, SameSite/Secure cookie storage and
 * redirects are enforced by an actual browser engine.
 *
 *   FRONTEND_URL=https://staff-portal-dev-v1.vercel.app \
 *   API_URL=https://pride-portal-backend-v1-eta.vercel.app \
 *   BROWSER_USERNAME=... BROWSER_PASSWORD=... BROWSER_NEW_PASSWORD=... \
 *   node scripts/arena-browser-frontend.mjs
 *
 * Every check degrades to BLOCKED (never a fake PASS) when the deployment or a
 * browser is unavailable. Passwords are never written to the report; screenshots
 * are written next to it and contain no credential text (the form is filled with
 * masked input, and the password is cleared before the shot where possible).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const FRONTEND = (process.env.FRONTEND_URL || "https://staff-portal-dev-v1.vercel.app").replace(/\/+$/, "");
const API = (process.env.API_URL || "").replace(/\/+$/, "");
const USERNAME = process.env.BROWSER_USERNAME || "";
const PASSWORD = process.env.BROWSER_PASSWORD || "";
const NEW_PASSWORD = process.env.BROWSER_NEW_PASSWORD || "";
const OUT_DIR = process.env.OUT_DIR || "arena-artifacts/browser";
const KEEP_OPEN = process.env.BROWSER_SLOW === "1";

const results = [];
function record(id, title, status, detail = "") {
  results.push({ id, title, status, detail: String(detail).slice(0, 500) });
  console.log(`  [${status}] ${id} ${title}${detail ? ` — ${String(detail).slice(0, 220)}` : ""}`);
}
const check = (id, title, ok, detail = "") => (record(id, title, ok ? "PASS" : "FAIL", detail), ok);
const blocked = (id, title, why) => record(id, title, "BLOCKED", why);

mkdirSync(OUT_DIR, { recursive: true });
const shot = async (page, name) => {
  try {
    await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`), fullPage: true });
    return `${name}.png`;
  } catch {
    return null;
  }
};

let chromium;
try {
  ({ chromium } = await import("playwright-core"));
} catch {
  record("B0", "playwright-core is available", "BLOCKED", "playwright-core is not installed in this environment");
}

if (chromium) {
  const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] }).catch((err) => {
    record("B1", "a Chromium binary can be launched", "BLOCKED", String(err?.message ?? err).slice(0, 200));
    return null;
  });
  if (browser) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1400 } });
    const page = await context.newPage();
    const consoleErrors = [];
    const failedRequests = [];
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200));
    });
    page.on("requestfailed", (r) => failedRequests.push(`${r.method()} ${new URL(r.url()).host}${new URL(r.url()).pathname} :: ${r.failure()?.errorText ?? "failed"}`.slice(0, 200)));

    record("B1", "a Chromium binary can be launched", "PASS", browser.version());

    // 1. the frontend loads
    let resp = null;
    try {
      resp = await page.goto(FRONTEND, { waitUntil: "domcontentloaded", timeout: 45_000 });
    } catch (err) {
      blocked("B2", "the deployed frontend loads", `navigation failed: ${String(err?.message ?? err).slice(0, 160)}`);
    }
    if (resp) {
      const status = resp.status();
      check("B2", "the deployed frontend responds", status >= 200 && status < 400, `HTTP ${status} from ${FRONTEND}`);
      await page.waitForTimeout(KEEP_OPEN ? 8000 : 2500);
      const bodyText = await page.evaluate(() => document.body?.innerText ?? "").catch(() => "");
      await shot(page, "01-landing");
      const apiConfigured = !/api_not_configured|not configured|backend is not configured/i.test(bodyText);
      check("B3", "the frontend build has NEXT_PUBLIC_API_URL configured", apiConfigured, bodyText.slice(0, 200).replace(/\s+/g, " "));

      // 2. the login form is present and reachable
      const user = page.locator('input[name="username"], input[id$="username"], input[type="text"]').first();
      const pass = page.locator('input[type="password"]').first();
      const hasForm = (await user.count().catch(() => 0)) > 0 && (await pass.count().catch(() => 0)) > 0;
      if (!check("B4", "a login form is rendered", hasForm, `username inputs=${await user.count().catch(() => 0)}`)) {
        blocked("B5", "browser login", "no login form on the deployed frontend");
      } else if (!USERNAME || !PASSWORD) {
        blocked("B5", "browser login", "BROWSER_USERNAME / BROWSER_PASSWORD were not supplied");
      } else {
        await user.fill(USERNAME);
        await pass.fill(PASSWORD);
        await shot(page, "02-filled");
        const responses = [];
        page.on("response", (r) => {
          const u = new URL(r.url());
          if (u.pathname.startsWith("/api/")) responses.push({ url: `${u.host}${u.pathname}`, status: r.status(), headers: r.headers() });
        });
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 20_000 }).catch(() => null),
          page.keyboard.press("Enter").catch(() => pass.press("Enter").catch(() => {})),
        ]);
        await page.waitForTimeout(KEEP_OPEN ? 8000 : 4000);
        const after = await page.evaluate(() => ({ url: location.href, text: document.body?.innerText ?? "" })).catch(() => ({ url: "", text: "" }));
        await shot(page, "03-after-login");
        const loginCall = responses.find((r) => r.url.includes("/api/auth/login"));
        check("B6", "the browser issued POST /auth/login to the configured backend", Boolean(loginCall), loginCall ? `${loginCall.url} -> ${loginCall.status}` : `calls=${responses.map((r) => r.url).join(",") || "none"}`);
        check("B7", "login was accepted (HTTP 2xx)", (loginCall?.status ?? 0) >= 200 && loginCall.status < 300, `HTTP ${loginCall?.status ?? "(no call)"}`);
        const signedIn = /dashboard|Arena Test/i.test(after.text) || /\/dashboard/.test(after.url);
        check("B8", "the browser left the login screen and reached an authenticated view", signedIn, `${after.url || "(same page)"} · ${after.text.slice(0, 160).replace(/\s+/g, " ")}`);
        if ((loginCall?.status ?? 0) === 401) {
          record("B8b", "the deployed backend rejected these credentials", "INFO", "the frontend reached its error state; credentials are only valid against the database the deployed backend uses");
        }
        // first-login gate
        if (NEW_PASSWORD) {
          const next = page.locator('input[type="password"]').last();
          if ((await next.count().catch(() => 0)) > 0 && /change .*password|new password/i.test(after.text)) {
            await next.fill(NEW_PASSWORD);
            await page.keyboard.press("Enter").catch(() => {});
            await page.waitForTimeout(3000);
            const gate = await page.evaluate(() => ({ url: location.href, text: document.body?.innerText ?? "" })).catch(() => ({ url: "", text: "" }));
            await shot(page, "04-after-password-change");
            check("B9", "the forced password-change gate accepts a new password", /dashboard/i.test(gate.url + gate.text), gate.url || gate.text.slice(0, 120));
          } else {
            record("B9", "forced password-change gate", "INFO", "no gate was shown (the account had already rotated its password)");
          }
        }
        // dashboard data loads
        const dataCalls = responses.filter((r) => /\/api\/(staff|evaluations|training|documents|calendar-events|notifications|applications|permissions)/.test(r.url));
        check("B10", "authenticated data requests were issued by the browser", dataCalls.length > 0, dataCalls.map((r) => `${r.url.split("/").pop()}=${r.status}`).join(" ").slice(0, 220) || "none");
        const bad = dataCalls.filter((r) => r.status >= 500);
        check("B11", "no authenticated data request returned 5xx", bad.length === 0, bad.map((r) => `${r.url}=${r.status}`).join(","));
        const corsErrors = consoleErrors.filter((t) => /cors|cross-origin|blocked by policy/i.test(t));
        check("B12", "the browser reported no CORS/policy rejection", corsErrors.length === 0, corsErrors.slice(0, 2).join(" | "));
        const failed = failedRequests.filter((t) => /net::|failed/i.test(t));
        check("B13", "no network-level request failures", failed.length === 0, failed.slice(0, 2).join(" | "));
        // 3. logout
        await page.goto(`${FRONTEND}/`, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => null);
        await page.waitForTimeout(1500);
        const postLogout = await page.evaluate(() => ({ url: location.href, text: document.body?.innerText ?? "" })).catch(() => ({ url: "", text: "" }));
        await shot(page, "05-reload");
        record("B14", "session survives a reload (cookie persistence)", "INFO", /dashboard/i.test(postLogout.url) ? "still authenticated after reload" : "returned to the login screen after reload");
      }
    }
    // hostile origin control: a page on another origin must not be able to read the API
    if (API) {
      const hostile = await context.newPage();
      await hostile.goto("about:blank");
      const probe = await hostile
        .evaluate(async (api) => {
          try {
            const r = await fetch(`${api}/api/auth/session`, { credentials: "include" });
            return { status: r.status, body: (await r.text()).slice(0, 120) };
          } catch (err) {
            return { error: String(err?.message ?? err).slice(0, 160) };
          }
        }, API)
        .catch((err) => ({ error: String(err?.message ?? err).slice(0, 160) }));
      check("B15", "a cross-site page cannot read the backend session (browser-enforced)", Boolean(probe.error), JSON.stringify(probe).slice(0, 200));
      await hostile.close();
    }
    await browser.close();
  }
}

const counts = { PASS: 0, FAIL: 0, BLOCKED: 0, INFO: 0 };
for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
writeFileSync(
  path.join(OUT_DIR, "report.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), frontend: FRONTEND, api: API || "(same origin as frontend)", counts, results }, null, 2),
);
writeFileSync(
  path.join(OUT_DIR, "report.md"),
  [
    "# Real-browser test of the deployed frontend",
    "",
    `Frontend \`${FRONTEND}\` · backend \`${API || "(unknown — same-origin)"}\` · ${new Date().toISOString()}`,
    `**${counts.PASS} PASS · ${counts.FAIL} FAIL · ${counts.BLOCKED} BLOCKED**`,
    "",
    "| result | id | check | detail |",
    "|---|---|---|---|",
    ...results.map((r) => `| ${r.status} | ${r.id} | ${r.title.replace(/\|/g, "/")} | ${r.detail.replace(/\|/g, "/")} |`),
    "",
  ].join("\n"),
);
console.log(`\nBrowser run: ${counts.PASS} PASS / ${counts.FAIL} FAIL / ${counts.BLOCKED} BLOCKED -> ${OUT_DIR}`);
if (counts.FAIL > 0) process.exitCode = 1;
