#!/usr/bin/env node
/**
 * Disposable real-browser verification for the private bootstrap console.
 * The API must be a development server on a loopback replica-set MongoDB with
 * synthetic bootstrap settings. This script never reads or prints a MongoDB
 * URI, password, authenticator secret, cookie value, or response body.
 */
import { createHmac, randomBytes } from "node:crypto";
import { chromium } from "playwright-core";

const API = process.env.API_URL || "http://127.0.0.1:3000";
const SECRET = process.env.BOOTSTRAP_MFA_SECRET || "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const results = [];

function record(id, title, status) {
  results.push({ id, title, status });
  console.log(`[${status}] ${id} ${title}`);
  // Assertion IDs are safe to surface as PR annotations; never include bodies,
  // credentials, cookie values, or browser diagnostics in the annotation.
  if (status === "FAIL") console.error(`::error::Bootstrap browser ${id}: ${title}`);
}
function check(id, title, ok) {
  record(id, title, ok ? "PASS" : "FAIL");
  return ok;
}
function required(id, title, ok) {
  if (!check(id, title, ok)) throw new Error(`bootstrap browser check ${id} failed`);
}
async function responseDetails(response) {
  let code = "unknown";
  try {
    const body = await response.json();
    if (typeof body?.code === "string") code = body.code;
  } catch {
    // Non-JSON framework responses still have a useful safe status.
  }
  return { status: response.status(), code };
}

function decodeBase32(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const normalized = secret.trim().toUpperCase().replace(/=+$/, "").replace(/\s/g, "");
  if (!/^[A-Z2-7]+$/.test(normalized)) throw new Error("invalid synthetic MFA secret");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of normalized) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes);
}

// Independent RFC 6238 calculation used only to drive the browser test.
function totp(atMs = Date.now()) {
  const key = decodeBase32(SECRET);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(Math.floor(atMs / 30_000)));
  const digest = createHmac("sha1", key).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

function syntheticPassword() {
  let value;
  do value = randomBytes(24).toString("base64url");
  while (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value));
  return value;
}

async function enterCode(input, code) {
  await input.fill("");
  await input.pressSequentially(code);
  await input.press("Tab");
}

async function launchBrowser() {
  for (const options of [{ channel: "chrome" }, {}]) {
    try {
      return await chromium.launch({ headless: true, ...options });
    } catch {
      // Try the bundled Chromium when Chrome is not installed on the runner.
    }
  }
  throw new Error("No Chrome/Chromium available for the disposable bootstrap test");
}

const browser = await launchBrowser();
const context = await browser.newContext();
const page = await context.newPage();
page.setDefaultTimeout(30_000);
const suffix = randomBytes(4).toString("hex");
const username = `browser-owner-${suffix}`;
const email = `browser-owner-${suffix}@example.test`;
const password = syntheticPassword();
let stage = "initial render";

try {
  await page.goto(`${API}/bootstrap`);
  required("B1", "the private console renders for the explicitly enabled disposable target",
    await page.getByRole("heading", { name: "Database initialization" }).isVisible());

  stage = "invalid MFA";
  const unlockInput = page.getByLabel("Six-digit authenticator code", { exact: true });
  const validCode = totp();
  const invalidCode = validCode === "000000" ? "000001" : "000000";
  await enterCode(unlockInput, invalidCode);
  const invalidResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/bootstrap/access") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Unlock private console" }).click();
  const invalidResponse = await invalidResponsePromise;
  const invalidDetails = await responseDetails(invalidResponse);
  required("B2", "an invalid authenticator code is refused without unlocking the plan",
    invalidDetails.status === 401 && await unlockInput.isVisible());

  stage = "valid MFA";
  const accessResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/bootstrap/access") && response.request().method() === "POST");
  const expectedAccessCode = totp();
  await enterCode(unlockInput, expectedAccessCode);
  await page.getByRole("button", { name: "Unlock private console" }).click();
  const accessResponse = await accessResponsePromise;
  const accessDetails = await responseDetails(accessResponse);
  if (accessDetails.status !== 200) {
    let requestKind = "missing";
    try {
      const raw = accessResponse.request().postData();
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed?.mfaCode === expectedAccessCode) requestKind = "expected";
      else if (parsed?.mfaCode === invalidCode) requestKind = "invalid";
      else requestKind = "other";
    } catch {
      requestKind = "unparseable";
    }
    const inputMatches = await unlockInput.inputValue() === expectedAccessCode;
    console.error(`::error::Bootstrap access HTTP ${accessDetails.status} code ${accessDetails.code} requestKind=${requestKind} inputMatches=${inputMatches}`);
  }
  required("B3", "a valid authenticator code unlocks private access", accessDetails.status === 200);
  await page.locator(".plan-summary").waitFor();
  const planInventory = await page.locator(".plan-details").innerText();
  const inventoryComplete = [
    "Existing collections",
    "Preserved collections",
    "Missing collections",
    "Existing application indexes",
    "Missing indexes",
    "Conflicting indexes",
    "Unexpected collections",
    "Document counts",
    "Owner account details",
  ].every((label) => planInventory.includes(label));
  check("B4", "the unlocked view contains the complete read-only review inventory",
    await page.getByRole("heading", { name: "2. Read-only reconciliation plan", exact: true }).isVisible() &&
      inventoryComplete && (await page.locator(".plan-summary").innerText()).includes("Current plan digest"));

  // Look at the cookie jar rather than cookies(API): a Path=/api/bootstrap
  // cookie is not returned for the root URL, and Secure cookies may be hidden.
  const accessCookies = await context.cookies();
  const accessCookie = accessCookies.find((cookie) => cookie.name === "ph_bootstrap_access");
  check("B5", "Chrome stores the bootstrap access cookie as HttpOnly and SameSite=Strict",
    Boolean(accessCookie && accessCookie.httpOnly && accessCookie.sameSite === "Strict" &&
      accessCookie.path === "/api/bootstrap"));
  const rawCookie = (await accessResponse.headerValues("set-cookie")).join("; ");
  check("B6", "the access cookie has no Domain attribute and is not JavaScript-readable",
    Boolean(rawCookie) && !/Domain=/i.test(rawCookie) &&
      /HttpOnly/i.test(rawCookie) && /SameSite=Strict/i.test(rawCookie));

  stage = "database initialization";
  const initializeMfaInput = page.getByLabel("Fresh six-digit authenticator code", { exact: true });
  await enterCode(initializeMfaInput, totp());
  const initializeResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/bootstrap/initialize") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Initialize database", exact: true }).click();
  const initializeResponse = await initializeResponsePromise;
  const initializeDetails = await responseDetails(initializeResponse);
  required("B6A", "the browser initializes and verifies schema before requesting Owner credentials",
    initializeDetails.status === 200);
  await page.getByText(/Database initialization is complete and verified/).waitFor();
  check("B6B", "schema verification does not create an Owner or expose credentials",
    await page.getByRole("button", { name: "Create Owner", exact: true }).isVisible());

  stage = "credential entry";
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Display name", { exact: true }).fill("Disposable Browser Owner");
  await page.getByLabel("Email", { exact: true }).fill(email);
  const passwordInput = page.getByLabel("Temporary password", { exact: true });
  await passwordInput.fill(password);
  const confirmationInput = page.getByLabel("Confirm temporary password", { exact: true });
  await confirmationInput.fill(password);
  check("B7", "the temporary credential uses a password input rather than a visible text field",
    await passwordInput.getAttribute("type") === "password");
  const executeMfaInput = page.getByLabel("Fresh six-digit authenticator code", { exact: true });
  let expectedExecuteCode = totp();
  await enterCode(executeMfaInput, expectedExecuteCode);
  const createButton = page.getByRole("button", { name: "Create Owner", exact: true });
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent === "Create Owner");
    return button && !button.disabled;
  });

  stage = "stale plan digest";
  // Intercept only this disposable request to prove the browser handles a
  // stale reviewed plan without changing any database state.
  await page.route("**/api/bootstrap/execute", async (route) => {
    const parsed = JSON.parse(route.request().postData() || "{}");
    parsed.planDigest = "0".repeat(64);
    await route.continue({ postData: JSON.stringify(parsed) });
  });
  const staleResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/bootstrap/execute") && response.request().method() === "POST");
  await createButton.click();
  const staleResponse = await staleResponsePromise;
  await page.unroute("**/api/bootstrap/execute");
  const staleDetails = await responseDetails(staleResponse);
  required("B7A", "a stale plan digest is refused in the real browser", staleDetails.status === 409);
  await page.getByText(/reviewed plan is stale/i).waitFor();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('input[type="password"]')].every((input) => input.value === ""));
  check("B7B", "the browser clears credentials and refreshes after a rejected plan",
    await passwordInput.inputValue() === "" && await confirmationInput.inputValue() === "" &&
      await createButton.isVisible());

  // The rejected attempt did not create a durable run. Refill the synthetic
  // credentials and use a fresh authenticator step for the valid request.
  await passwordInput.fill(password);
  await confirmationInput.fill(password);
  expectedExecuteCode = totp();
  await enterCode(executeMfaInput, expectedExecuteCode);
  await page.waitForFunction(() => {
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent === "Create Owner");
    return button && !button.disabled;
  });

  stage = "Owner creation";
  const createResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/bootstrap/execute") && response.request().method() === "POST");
  await createButton.click();
  const createResponse = await createResponsePromise;
  const createDetails = await responseDetails(createResponse);
  if (createDetails.status !== 200) {
    let requestKind = "missing";
    try {
      const raw = createResponse.request().postData();
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed?.mfaCode === expectedExecuteCode) requestKind = "expected";
      else requestKind = "other";
    } catch {
      requestKind = "unparseable";
    }
    console.error(`::error::Bootstrap execute HTTP ${createDetails.status} code ${createDetails.code} requestKind=${requestKind}`);
  }
  required("B8", "the browser creates one synthetic Owner from the reviewed plan",
    createDetails.status === 200);
  await page.getByText(/Owner initialization completed/).waitFor();
  const browserState = await page.evaluate(() => ({
    url: location.href,
    local: Object.values(localStorage).join(""),
    session: Object.values(sessionStorage).join(""),
  }));
  check("B9", "the password is absent from the URL and browser storage",
    !browserState.url.includes(password) && !browserState.local.includes(password) &&
      !browserState.session.includes(password));

  // Reload clears React state but retains the short-lived access cookie. A fresh
  // MFA unlock must show the durable completed run, not another create form.
  stage = "reload recovery";
  await page.reload();
  const reloadMfaInput = page.getByLabel("Six-digit authenticator code", { exact: true });
  await enterCode(reloadMfaInput, totp());
  await page.getByRole("button", { name: "Unlock private console" }).click();
  await page.locator(".plan-summary").waitFor();
  const summary = await page.locator(".plan-summary").innerText();
  const bodyText = await page.locator("body").innerText();
  const completeMessage = /This (?:Owner )?run is complete/.test(bodyText);
  const ownerCount = /Existing Owners:\s*1/.test(summary);
  const createVisible = await page.getByRole("button", { name: "Create Owner", exact: true }).isVisible();
  const runStatus = /Durable run:\s*([a-z]+)/.exec(summary)?.[1] || "missing";
  if (!completeMessage || !ownerCount || createVisible) {
    console.error(`::error::Bootstrap reload recovery completeMessage=${completeMessage} ownerCount=${ownerCount} createVisible=${createVisible} runStatus=${runStatus}`);
  }
  check("B10", "reload recovery shows the completed run and exactly one existing Owner",
    completeMessage && ownerCount && !createVisible);
} catch (err) {
  record("X0", `disposable bootstrap browser flow aborted during ${stage}`, "FAIL");
  // Error names/stages are safe; do not print Playwright messages that could
  // include form values or response contents.
  console.error(`::error::Bootstrap browser aborted during ${stage} (${err instanceof Error ? err.name : "unknown"})`);
} finally {
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
}

const failed = results.filter((result) => result.status === "FAIL").length;
console.log(`=== ${results.length - failed} passed, ${failed} failed ===`);
console.log(`::notice::Bootstrap browser assertions: ${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
