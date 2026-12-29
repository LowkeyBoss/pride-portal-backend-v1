import assert from "node:assert/strict";
import fs from "node:fs";
import path, { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  B,
  api,
  origin,
  apiHost,
  clientHost,
  fresh,
  command,
  require,
  guard,
  safeEnv,
  run,
  control,
  tools,
  preflight,
} from "./local.mjs";
const staff = [
  ["owner", "Owner", "Test Owner", "test.owner"],
  ["admin", "Administrator", "Test Admin", "test.admin"],
  [
    "senior_mod",
    "Senior Moderator",
    "Test Senior Moderator",
    "test.senior_moderator",
  ],
  ["moderator", "Moderator", "Test Moderator", "test.moderator"],
  [
    "junior_mod",
    "Junior Moderator",
    "Test Junior Moderator",
    "test.junior_moderator",
  ],
];

let stage = "initialization";
const events = [];
export async function verify(op, resources) {
  const { db, dir, port } = resources;
  if (op === "contracts") {
    for (const allowed of [true, false]) {
      const r = await resources.request(
        "/api/auth/session",
        {
          Origin: allowed ? origin : origin + ".invalid",
          "Access-Control-Request-Method": "POST",
        },
        "OPTIONS",
      );
      assert.equal(
        r.headers["access-control-allow-origin"],
        allowed ? origin : undefined,
      );
      assert.equal(
        r.headers["access-control-allow-credentials"],
        allowed ? "true" : undefined,
      );
    }
    const r = await resources.request("/api/auth/session", { Origin: origin });
    assert(r.headers["x-request-id"]);
    assert.equal(JSON.parse(r.body).authenticated, false);
    return;
  }
  assert.equal(op, "five-ranks");
  const { chromium } = require("playwright-core"),
    executablePath = fs.realpathSync(process.env.CHROMIUM_PATH),
    libDir = dirname(path.resolve(process.env.CHROMIUM_PATH));
  const { hashPassword, verifyPassword } = require(
    join(B, "src/lib/password-hasher.js"),
  );
  // Install the per-run certificate in a private NSS profile. No TLS exceptions.
  const nss = join(dir, ".pki/nssdb");
  fs.mkdirSync(nss, { recursive: true });
  for (const args of [
    ["-N", "--empty-password"],
    ["-A", "-n", "phase3c", "-t", "C,,", "-i", join(dir, "tls.pem")],
  ])
    execFileSync("certutil", ["-d", "sql:" + nss, ...args], {
      env: safeEnv(),
      stdio: "ignore",
    });
  let browser;
  try {
    const accounts = db.collection("staffAccounts");
    assert.equal(await accounts.countDocuments({}), 0);
    const applicant = "applicant@example.test",
      answer = "Synthetic approved response",
      diagnostic = "fixture-private-diagnostic";
    const ownerTemp = fresh();
    const now = new Date().toISOString();
    // Private fixture, only if the dedicated in-process database is empty.
    await accounts.insertOne({
      _id: "staff_" + randomUUID(),
      staffCode: "PH-0001",
      username: staff[0][3],
      displayName: staff[0][2],
      email: null,
      rank: "owner",
      status: "active",
      staffStatus: "active",
      standing: "good",
      standingReason: null,
      statusSince: now,
      mustChangePassword: true,
      tokenVersion: 1,
      passwordHash: await hashPassword(ownerTemp),
      discordUsername: null,
      discordId: null,
      avatarUrl: null,
      bannerUrl: null,
      birthday: "02-29-2000",
      birthYear: 2000,
      timezone: "UTC",
      pronouns: "they/them",
      bio: null,
      joinedAt: "02-29-2024",
      staffSince: "02-29-2024",
      lastActiveAt: null,
      settings: {},
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      createdBy: null,
      updatedBy: null,
    });
    await db.collection("applicationSubmissions").insertOne({
      _id: "fixture-submission",
      formId: "fixture-form",
      formVersion: "v1",
      source: "manual",
      sourceMetadata: { diagnostic },
      applicantStaffId: null,
      applicantName: "Fixture Applicant",
      applicantEmail: applicant,
      updatedBy: null,
      reviewedBy: null,
      createdAt: now,
      submittedAt: now,
      updatedAt: now,
      status: "new",
      answers: { response: answer, internal: diagnostic },
      formSnapshot: {
        id: "fixture-form",
        historyKey: "fixture-form",
        versionLabel: "v1",
        title: "Fixture intake",
        description: "Synthetic only",
        questions: [
          {
            id: "response",
            type: "short_text",
            prompt: "Response?",
            required: true,
          },
        ],
        settings: {
          introMessage: "",
          confirmationMessage: "",
          allowMultipleSubmissions: false,
        },
        source: "manual",
        sourceMetadata: { diagnostic },
      },
    });
    stage = "Chromium startup";
    browser = await chromium.launch({
      executablePath,
      headless: true,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        LD_LIBRARY_PATH: `${libDir}/lib:${libDir}`,
      },
      args: [
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--no-proxy-server",
        `--host-resolver-rules=MAP ${clientHost} 127.0.0.1:${port}, MAP ${apiHost} 127.0.0.1:${port}, MAP * ~NOTFOUND`,
      ],
    });
    console.log(
      "Chromium",
      browser.version(),
      "MongoDB",
      "authenticated local replica set",
      "isolated build test",
    );
    const temporaryFingerprints = new Set();
    const pageErrors = [];
    const rememberUnique = (value) => {
      assert.ok(
        value.length >= 24 && /[a-z]/i.test(value) && /[0-9]/.test(value),
      );
      const digest = createHash("sha256").update(value).digest("hex");
      assert.ok(!temporaryFingerprints.has(digest));
      temporaryFingerprints.add(digest);
    };
    rememberUnique(ownerTemp);
    const apiCall = (page, path, method = "GET", data, headers = {}) =>
      page.evaluate(
        async ({ url, method, data, headers }) => {
          const r = await fetch(url, {
            method,
            credentials: "include",
            headers: {
              "X-Requested-With": "XMLHttpRequest",
              ...(data ? { "Content-Type": "application/json" } : {}),
              ...headers,
            },
            body: data ? JSON.stringify(data) : undefined,
          });
          return { status: r.status, body: await r.json() };
        },
        { url: api + "/api/" + path, method, data, headers },
      );
    async function login(person, temp) {
      const [rank, , displayName, username] = person;
      stage = "login page " + rank;
      const context = await browser.newContext({
        viewport: { width: 1440, height: 1024 },
        serviceWorkers: "block",
      });
      // Refuse any build-time URL other than the two test endpoints.
      await context.route("**/*", (route) => {
        const host = new URL(route.request().url()).origin;
        return [origin, api].includes(host)
          ? route.continue()
          : route.abort("blockedbyclient");
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const calls = [];
      page.on("pageerror", (e) => {
        pageErrors.push(e.name);
        events.push("page " + e.name);
      });
      page.on("request", (req) => {
        if (req.url().startsWith(api + "/api/")) {
          const path = new URL(req.url()).pathname.slice(4);
          calls.push(path);
        }
      });
      page.on("requestfailed", (req) => {
        if ([origin, api].includes(new URL(req.url()).origin))
          events.push(
            "test request failed " +
              (req.failure()?.errorText?.split(" ")[0] || "unknown"),
          );
      });
      const initial = page.waitForResponse(
        (r) => r.url() === api + "/api/auth/session",
      );
      await page.goto(origin + "/");
      const first = await initial;
      assert.equal(first.status(), 200);
      assert.equal((await first.json()).authenticated, false);
      await page.locator("#identifier").waitFor();
      assert.ok(
        (await page.locator("label[for=identifier]").textContent()).startsWith(
          "Username",
        ),
      );
      if (rank === "owner") {
        stage = "anonymous deep link";
        await page.goto(origin + "/dashboard/management");
        await page.waitForURL(origin + "/");
        await page.locator("#identifier").waitFor();
        assert.equal(await page.locator("main#main").count(), 0);
        stage = "invalid account";
        const invalid = page.waitForResponse(
          (r) =>
            r.url() === api + "/api/auth/login" &&
            r.request().method() === "POST",
        );
        await page.locator("#identifier").fill("missing.staff");
        await page.locator("#password").fill(fresh());
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        assert.equal((await invalid).status(), 401);
        await page.locator("form [role=alert]").first().waitFor();
      }
      stage = "temporary sign-in " + rank;
      await page.locator("#identifier").fill(username);
      await page.locator("#password").fill(temp);
      const loginResponse = page.waitForResponse(
        (r) =>
          r.url() === api + "/api/auth/login" &&
          r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      const signed = await loginResponse;
      assert.equal(signed.status(), 200);
      const sessionCookie = (await context.cookies(api)).find(
        (c) => c.name === "ph_session",
      );
      assert.ok(
        sessionCookie &&
          sessionCookie.secure &&
          sessionCookie.httpOnly &&
          sessionCookie.sameSite === "None",
      );
      await page.locator("#gate-current").waitFor();
      assert.equal(await page.locator("main#main,nav").count(), 0);
      if (rank === "admin") {
        stage = "forced-change deep link";
        await page.goto(origin + "/dashboard/management");
        await page.locator("#gate-current").waitFor();
        assert.equal(await page.locator("main#main,nav").count(), 0);
        await page.goto(origin + "/");
        await page.locator("#gate-current").waitFor();
      }
      if (rank === "junior_mod") {
        stage = "forced-change logout";
        await page.getByRole("button", { name: "Sign out" }).click();
        await page.locator("#identifier").waitFor();
        assert.ok(
          !(await context.cookies(api)).some((c) => c.name === "ph_session"),
        );
        await page.locator("#identifier").fill(username);
        await page.locator("#password").fill(temp);
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await page.locator("#gate-current").waitFor();
      }
      stage = "rotation " + rank;
      const replacement = fresh();
      await page.locator("#gate-current").fill(temp);
      await page.locator("#gate-next").fill(replacement);
      if (rank === "owner") {
        await page.locator("#gate-confirm").fill(fresh());
        await page.getByRole("button", { name: "Save and continue" }).click();
        await page.getByRole("alert").first().waitFor();
      }
      assert.ok(
        calls.every((path) =>
          ["/auth/login", "/auth/session", "/auth/logout"].includes(path),
        ),
      );
      await page.locator("#gate-confirm").fill(replacement);
      const offset = calls.length;
      await page.getByRole("button", { name: "Save and continue" }).click();
      await page.waitForURL(origin + "/dashboard", { timeout: 15000 });
      await page.locator("main#main h1").first().waitFor();
      assert.ok(
        (await page.locator("body").textContent()).includes(
          "Signed in as " + displayName,
        ),
      );
      assert.ok(
        !(await page.evaluate(() => document.cookie.includes("ph_session="))),
      );
      assert.deepEqual(calls.slice(offset, offset + 3), [
        "/auth/password",
        "/auth/session",
        "/permissions/effective",
      ]);
      const changed = (await context.cookies(api)).find(
        (c) => c.name === "ph_session",
      );
      assert.ok(
        changed && changed.value !== sessionCookie.value && changed.httpOnly,
      );
      assert.ok(
        !(await page.evaluate(
          ([a, b]) =>
            [a, b].some((v) =>
              JSON.stringify([localStorage, sessionStorage]).includes(v),
            ),
          [temp, replacement],
        )),
      );
      const account = await accounts.findOne({ username });
      assert.equal(account.rank, rank);
      assert.equal(account.mustChangePassword, false);
      assert.equal(account.tokenVersion, 2);
      assert.ok(await verifyPassword(replacement, account.passwordHash));
      assert.ok(!(await verifyPassword(temp, account.passwordHash)));
      const livePanel = page.getByRole("region", {
        name: "Staff directory summary",
      });
      const total = await accounts.countDocuments({ archivedAt: null });
      await livePanel.getByText(String(total), { exact: true }).waitFor();
      assert.equal(
        await page.getByText("Staff Online", { exact: true }).count(),
        0,
      );
      assert((await livePanel.ariaSnapshot()).includes("Staff accounts"));
      stage = "dashboard refresh " + rank;
      await page.reload();
      await page.locator("main#main h1").first().waitFor();
      await signOut(page, context);
      stage = "retired temporary password " + rank;
      await page.locator("#identifier").fill(username);
      await page.locator("#password").fill(temp);
      const rejected = page.waitForResponse(
        (r) =>
          r.url() === api + "/api/auth/login" &&
          r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      assert.equal((await rejected).status(), 401);
      await page.locator("form [role=alert]").first().waitFor();
      assert.ok(
        !(await context.cookies(api)).some((c) => c.name === "ph_session"),
      );
      stage = "returning staff login " + rank;
      await page.locator("#identifier").fill(username);
      await page.locator("#password").fill(replacement);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL(origin + "/dashboard", { timeout: 15000 });
      await page.locator("main#main h1").first().waitFor();
      assert.ok(
        (await page.locator("body").textContent()).includes(
          "Signed in as " + displayName,
        ),
      );
      assert.equal(await page.locator("#gate-current").count(), 0);
      stage = "policy and date APIs " + rank;
      const rights = (await apiCall(page, "permissions/effective")).body
        .permissions;
      assert.ok(Array.isArray(rights));
      assert.equal(
        rights.includes("manage:staff_termination"),
        rank === "owner",
      );
      const ownerRow = await accounts.findOne({ rank: "owner" });
      assert.equal(
        (await apiCall(page, "permissions")).status,
        rank === "owner" ? 200 : 403,
      );
      assert.equal(
        (await apiCall(page, "applications/submissions")).status,
        ["admin", "owner"].includes(rank) ? 200 : 403,
      );
      if (rank === "junior_mod") {
        assert.equal(
          (await apiCall(page, "staff/" + ownerRow._id)).status,
          403,
        );
        const basic = (await apiCall(page, "staff")).body.staff.find(
          (r) => r.id === ownerRow._id,
        );
        assert.ok(
          basic.displayName &&
            !("email" in basic) &&
            !("birthday" in basic) &&
            !("statistics" in basic),
        );
        assert.equal(
          (await apiCall(page, "applications/submissions")).status,
          403,
        );
      }
      assert.equal(
        (await apiCall(page, "audit?limit=1")).status,
        rights.includes("view:audit") ? 200 : 403,
      );
      if (rank !== "owner")
        assert.equal(
          (await apiCall(page, "changelogs?id=test-missing", "DELETE")).status,
          403,
        );
      const reviewResponse = await apiCall(page, "applications/submissions");
      assert(!JSON.stringify(reviewResponse.body).includes(diagnostic));
      assert.equal(
        JSON.stringify(reviewResponse.body).includes(answer),
        rank === "admin" || rank === "owner",
      );
      if (rank === "junior_mod")
        for (const path of [
          "search?q=applicant",
          "notifications",
          "audit?limit=3",
          "dashboard/summary",
        ]) {
          const r = await apiCall(page, path);
          assert(
            !JSON.stringify(r.body).includes(diagnostic) &&
              !JSON.stringify(r.body).includes(applicant) &&
              !JSON.stringify(r.body).includes(answer),
          );
        }
      const myId = account._id;
      const profile = (await apiCall(page, "staff/" + myId)).body.staff;
      assert.equal(profile.birthday, "02-29-2000");
      if (rank === "owner") {
        const added = await apiCall(page, "calendar-events", "POST", {
          title: "Civil day rehearsal",
          type: "meeting",
          start: "02-29-2028",
          allDay: true,
        });
        assert.equal(added.status, 201);
        const log = await apiCall(page, "changelogs", "POST", {
          title: "Rehearsal",
          description: "Isolated release",
          precision: "date",
          recordedAt: "02-29-2028",
          status: "published",
        });
        assert.equal(log.status, 201);
        assert.equal(
          (
            await apiCall(page, "changelogs", "PATCH", {
              id: log.body.entry.id,
              status: "archived",
            })
          ).status,
          200,
        );
        assert.equal(
          (await apiCall(page, "changelogs?id=" + log.body.entry.id, "DELETE"))
            .status,
          200,
        );
      }
      assert.ok(
        (await apiCall(page, "calendar-events")).body.events.some(
          (e) => e.start === "02-29-2028" && e.allDay === true,
        ),
      );
      const showsSince = async (text) => {
        await page.goto(origin + "/dashboard/profile");
        await page
          .locator("main")
          .getByText(new RegExp(text))
          .first()
          .waitFor();
      };
      await showsSince("02-29-2024");
      const preference = await apiCall(page, "settings", "PUT", {
        dateFormat: "DD-MM-YYYY",
      });
      assert.equal(preference.status, 200);
      assert.equal(
        (await apiCall(page, "settings")).body.dateFormat,
        "DD-MM-YYYY",
      );
      assert.equal(
        (await apiCall(page, "staff/" + myId)).body.staff.birthday,
        "02-29-2000",
      );
      await showsSince("29-02-2024");
      await page.goto(origin + "/dashboard/settings?section=interface");
      const chooser = page.getByRole("combobox", { name: "Date format" });
      await chooser.waitFor();
      await chooser.click();
      const savedDate = page.waitForResponse(
        (r) =>
          r.url() === api + "/api/settings" && r.request().method() === "PUT",
      );
      await page
        .getByRole("listbox", { name: "Date format" })
        .getByText("YYYY-MM-DD", { exact: true })
        .click();
      assert.equal((await savedDate).status(), 200);
      assert.equal(
        (await apiCall(page, "settings")).body.dateFormat,
        "YYYY-MM-DD",
      );
      await showsSince("2024-02-29");
      console.log(
        "PASS",
        rank,
        "same leap day rendered in all three chosen formats; canonical profile value unchanged",
      );
      if (rights.includes("view:audit")) {
        assert.match(
          (await apiCall(page, "audit?limit=1")).body.items[0].createdAt,
          /^\d{4}-\d\d-\d\dT.*Z$/,
        );
        await page.goto(origin + "/dashboard/audit");
        await page.locator("main ol li button").first().waitFor();
      }
      await page.goto(origin + "/dashboard/settings?section=account");
      await page.locator("#st-birthday").waitFor();
      assert.equal(
        await page.locator("#st-birthday").inputValue(),
        "2000-02-29",
      );
      await page.locator("#st-email").fill(rank + "@example.test");
      const save = page.waitForResponse(
        (r) =>
          r.url() === api + "/api/staff/" + myId &&
          r.request().method() === "PATCH",
      );
      await page
        .getByRole("button", { name: "Save changes", exact: true })
        .first()
        .click();
      assert.equal((await save).status(), 200);
      assert.equal(
        (await apiCall(page, "staff/" + myId)).body.staff.email,
        rank + "@example.test",
      );
      console.log(
        "PASS",
        rank,
        "effective policy, direct authorization, UTC-independent birthday, settings persistence and profile edit",
      );
      stage = "management " + rank;
      await page.goto(origin + "/dashboard/management");
      if (rank === "owner" || rank === "admin") {
        const button = page.getByRole("button", { name: "Add staff member" });
        await button.waitFor();
        assert.ok(await button.isEnabled());
      } else {
        await page
          .getByText("This area is restricted", { exact: true })
          .waitFor();
        assert.equal(
          await page.getByRole("button", { name: "Add staff member" }).count(),
          0,
        );
      }
      console.log(
        "PASS",
        displayName,
        "first login, gate, rotation, dashboard refresh, old password rejected, new login and management boundary",
      );
      return { page, context };
    }
    async function signOut(page, context) {
      stage = "sign out";
      await page
        .locator('button[aria-label="Log out"]:visible')
        .first()
        .click();
      await page.locator("#identifier").waitFor();
      assert.ok(
        !(await context.cookies(api)).some((c) => c.name === "ph_session"),
      );
    }
    async function logout({ page, context }) {
      await signOut(page, context);
      await context.close();
    }
    async function add({ page }, person) {
      const [rank, label, displayName, username] = person;
      stage = "create " + rank;
      await page.goto(origin + "/dashboard/management");
      await page.getByRole("button", { name: "Add staff member" }).click();
      await page.locator("#add-display").fill(displayName);
      await page.locator("#add-username").fill(username);
      await page.locator("#add-du").waitFor();
      assert.ok(
        !(await page.locator("#add-du").inputValue()) &&
          !(await page.locator("#add-did").inputValue()),
      );
      assert.match(
        await page.locator("#add-since").inputValue(),
        /^\d{2}-\d{2}-\d{4}$/,
      );
      const select = page
        .getByRole("dialog")
        .getByRole("combobox", { name: "Rank" });
      await select.click();
      const options = page.getByRole("listbox", { name: "Rank" });
      await options.waitFor();
      assert.equal(
        await options.getByText("Owner", { exact: true }).count(),
        0,
      );
      if (rank !== "admin")
        assert.equal(
          await options.getByText("Administrator", { exact: true }).count(),
          0,
        );
      await options.getByText(label, { exact: true }).click();
      if (rank === "admin") {
        await page.locator("#add-bday").fill("04-31");
        await page.locator("#add-since").fill("2024-02-29");
        await page.getByRole("button", { name: "Create account" }).click();
        await page.locator("#add-since[aria-invalid=true]").waitFor();
        assert.equal(
          await page.locator("#add-bday").getAttribute("aria-invalid"),
          "true",
        );
      }
      await page.locator("#add-bday").fill("02-29-2000");
      await page.locator("#add-since").fill("02-29-2024");
      await page.getByRole("button", { name: "Generate", exact: true }).click();
      const post = page.waitForResponse(
        (r) =>
          r.url() === api + "/api/staff" && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Create account" }).click();
      const response = await post;
      assert.equal(response.status(), 201);
      assert.deepEqual(Object.keys(await response.json()).sort(), [
        "modId",
        "staff",
      ]);
      const issued = page.locator("#issued-password");
      await issued.waitFor();
      assert.ok(!(await issued.inputValue()));
      await page.getByRole("button", { name: "Reveal", exact: true }).click();
      const temp = await issued.inputValue();
      rememberUnique(temp);
      await page.getByRole("button", { name: "Done", exact: true }).click();
      assert.equal(await issued.count(), 0);
      assert.ok(
        !(await page.evaluate(
          (v) => JSON.stringify([localStorage, sessionStorage]).includes(v),
          temp,
        )),
      );
      const account = await accounts.findOne({ username });
      assert.equal(account.rank, rank);
      assert.equal(account.mustChangePassword, true);
      assert.equal(account.tokenVersion, 1);
      assert.equal(account.staffSince, "02-29-2024");
      assert.equal(account.birthday, "02-29-2000");
      assert.equal(account.discordId, null);
      assert.equal(account.discordUsername, null);
      assert.equal(account.email, null);
      assert.ok(await verifyPassword(temp, account.passwordHash));
      console.log(
        "PASS Add Staff",
        displayName,
        "no Discord/email; dates, private handoff and stored hash verified",
      );
      return temp;
    }
    const owner = await login(staff[0], ownerTemp);
    const adminTemp = await add(owner, staff[1]);
    const admin = await login(staff[1], adminTemp);
    stage = "test permission revision against existing Admin session";
    const target = (await accounts.findOne({ rank: "admin" }))._id;
    const key = "manage:staff_termination";
    const grant = async (scope, target, effect, permission = key) => {
      const rev = (await apiCall(owner.page, "permissions")).body.revision;
      assert.equal(
        (
          await apiCall(
            owner.page,
            "permissions",
            "PUT",
            { scope, target, permission, effect },
            { "If-Match": rev },
          )
        ).status,
        200,
      );
    };
    const allowed = async () =>
      (
        await apiCall(admin.page, "permissions/effective")
      ).body.permissions.includes(key);
    assert.equal(
      (
        await apiCall(admin.page, "staff/administration", "PATCH", {
          action: "role",
          staffId: target,
          role: "owner",
        })
      ).status,
      403,
    );
    await grant("rank", "admin", "allow");
    assert.equal(await allowed(), true);
    await grant("user", target, "deny");
    assert.equal(await allowed(), false);
    await grant("user", target, "allow");
    assert.equal(await allowed(), true);
    assert.equal(
      (
        await apiCall(admin.page, "staff/administration", "PATCH", {
          action: "remove",
          staffId: (await accounts.findOne({ rank: "owner" }))._id,
          reason: "synthetic reference",
        })
      ).status,
      403,
    );
    await grant("rank", "admin", "deny");
    assert.equal(await allowed(), false);
    console.log(
      "PASS all-Admin and selected-Admin policy changes applied to existing session; Owner target refused",
    );
    await owner.page.goto(origin + "/dashboard/tools/permissions");
    await owner.page
      .getByText("Latest policy changes", { exact: true })
      .waitFor();
    let seniorSession;
    for (const person of staff.slice(2)) {
      await admin.page.bringToFront();
      const temp = await add(admin, person);
      const active = await login(person, temp);
      if (person[0] === "senior_mod") {
        const senior = (await accounts.findOne({ rank: "senior_mod" }))._id;
        const review = "view:application_submissions";
        await grant("rank", "senior_mod", "deny", review);
        await grant("user", senior, "allow", review);
        assert.equal(
          (await apiCall(active.page, "applications/submissions")).status,
          200,
        );
        assert.equal(
          (await apiCall(active.page, "staff/" + target + "/applications"))
            .status,
          403,
        );
        await grant("user", senior, "deny", review);
        assert.equal(
          (await apiCall(active.page, "applications/submissions")).status,
          403,
        );
        console.log(
          "PASS Senior individual review allow overrides rank deny; history remains forbidden; review revoked on the same browser session",
        );
      }
      if (person[0] === "moderator") {
        const id = (await accounts.findOne({ rank: "moderator" }))._id,
          p = "view:calendar";
        await grant("rank", "moderator", "deny", p);
        assert.equal(
          (await apiCall(active.page, "calendar-events")).status,
          403,
        );
        await grant("user", id, "allow", p);
        assert.equal(
          (await apiCall(active.page, "calendar-events")).status,
          200,
        );
        const rev = (await apiCall(owner.page, "permissions")).body.revision;
        assert.equal(
          (
            await apiCall(
              owner.page,
              `permissions?scope=user&subject=${encodeURIComponent(id)}&permission=${encodeURIComponent(p)}`,
              "DELETE",
              null,
              { "If-Match": rev },
            )
          ).status,
          200,
        );
        assert.equal(
          (await apiCall(active.page, "calendar-events")).status,
          403,
        );
      }
      if (person[0] === "senior_mod") seniorSession = active;
      else await logout(active);
    }
    await admin.page.bringToFront();
    stage = "real API outage and recovery";
    const outagePage = await owner.context.newPage();
    await resources.restart(async () => {
      assert.equal((await resources.request("/api/health")).status, 503);
      await outagePage.goto(origin + "/dashboard");
      await outagePage
        .getByRole("heading", { name: "Session could not be verified" })
        .waitFor();
      assert.equal(
        await outagePage.getByText("Staff accounts", { exact: true }).count(),
        0,
      );
    });
    await outagePage
      .getByRole("button", { name: "Retry", exact: true })
      .click();
    await outagePage.getByText("Staff accounts", { exact: true }).waitFor();
    await outagePage.close();
    assert.equal(
      (await apiCall(seniorSession.page, "applications/submissions")).status,
      403,
    );
    await logout(seniorSession);
    assert.equal(
      (await apiCall(owner.page, "auth/session")).body.authenticated,
      true,
    );
    resources.browserRestartPassed = true;
    const before = (await apiCall(owner.page, "auth/session")).body;
    assert.equal(
      (
        await apiCall(owner.page, "auth/session/renew", "POST", null, {
          "X-CSRF-Token": "fixture-mismatch",
        })
      ).status,
      403,
    );
    const missing = await owner.page.evaluate(
      async (url) =>
        (await fetch(url, { method: "POST", credentials: "include" })).status,
      api + "/api/auth/session/renew",
    );
    assert.equal(missing, 403);
    const renewal = await apiCall(owner.page, "auth/session/renew", "POST");
    assert.equal(renewal.status, 200);
    assert.equal(
      renewal.body.session.absoluteExpiresAt,
      before.session.absoluteExpiresAt,
    );
    await owner.page.setViewportSize({ width: 390, height: 844 });
    await owner.page.goto(origin + "/dashboard/profile");
    await owner.page.locator("main h1").first().waitFor();
    assert(
      await owner.page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    await owner.page.keyboard.press("Tab");
    assert(
      await owner.page.evaluate(() => document.activeElement !== document.body),
    );
    await owner.page.setViewportSize({ width: 1440, height: 1024 });
    const savedCookie = (await owner.context.cookies(api)).find(
      (c) => c.name === "ph_session",
    );
    await logout(owner);
    const replay = await resources.request("/api/auth/session", {
      Cookie: "ph_session=" + savedCookie.value,
    });
    assert.equal(JSON.parse(replay.body).authenticated, false);
    const cdp = await admin.context.newCDPSession(admin.page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCookieControls", {
      enableThirdPartyCookieRestriction: true,
      disableThirdPartyCookieMetadata: true,
      disableThirdPartyCookieHeuristics: true,
    });
    await admin.page.reload();
    assert.equal(
      (await apiCall(admin.page, "auth/session")).body.authenticated,
      false,
    );
    // Same origin: non-API pages reach Next frontend and /api reaches backend.
    await admin.page.goto(api + "/dashboard/profile");
    await admin.page.locator("main h1").first().waitFor();
    assert.equal(
      (await apiCall(admin.page, "auth/session")).body.authenticated,
      true,
    );
    const sessions = db.collection("staffSessions"),
      current = await sessions.findOne({ staffId: target, revokedAt: null });
    assert(current);
    await sessions.updateOne(
      { _id: current._id },
      { $set: { absoluteExpiresAt: new Date(Date.now() - 60000) } },
    );
    assert.equal(
      (await apiCall(admin.page, "auth/session")).body.authenticated,
      false,
    );
    await sessions.updateOne(
      { _id: current._id },
      { $set: { revokedAt: new Date() } },
    );
    await admin.context.close();
    stage = "audit and final counts";
    assert.equal(await accounts.countDocuments({}), 5);
    assert.equal(
      await accounts.countDocuments({ rank: "owner", archivedAt: null }),
      1,
    );
    assert.equal(
      await db
        .collection("auditLogs")
        .countDocuments({ action: "staff.created" }),
      4,
    );
    assert.equal(
      await db
        .collection("auditLogs")
        .countDocuments({ action: "auth.password_changed" }),
      5,
    );
    assert.equal(
      await db.collection("staffSessions").countDocuments({ revokedAt: null }),
      0,
    );
    assert.equal(temporaryFingerprints.size, 5);
    assert.deepEqual(pageErrors, []);
    console.log(
      "PASS 5 unique temporary credentials; 1 isolated Owner, 4 creation and 5 password-change audits, 0 active sessions, 0 page errors.",
    );
  } catch (e) {
    console.error("Browser stage:", stage);
    throw e;
  } finally {
    if (browser) await browser.close();
  }
}
async function regression(f) {
  const cwd = preflight(f),
    d = control(),
    paths = tools();
  await run(
    process.execPath,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "--reporter=json",
      "--outputFile=" + join(d, "mongo-tests.json"),
    ],
    B,
    safeEnv(paths),
    join(d, "mongo-tests.log"),
  );
  const tests = JSON.parse(fs.readFileSync(join(d, "mongo-tests.json")));
  assert.equal(tests.numPassedTests, tests.numTotalTests);
  assert(tests.numTotalTests >= 346);
  console.log("Mongo tests", tests.numPassedTests);
  const bin = fs.realpathSync(process.env.PGBIN),
    dir = fs.mkdtempSync(join(d, "pg-")),
    data = join(dir, "data"),
    db = "phase4_test_" + randomUUID().replaceAll("-", "");
  const env = safeEnv({ LD_LIBRARY_PATH: join(bin, "../lib"), LANG: "C" });
  const pg = (tool, args) =>
    execFileSync(join(bin, tool), args, { env, stdio: "ignore" });
  let live = false;
  try {
    pg("initdb", ["-D", data, "-A", "trust", "-U", "fixture", "--no-locale"]);
    pg("pg_ctl", [
      "-D",
      data,
      "-l",
      join(dir, "log"),
      "-o",
      `-k ${dir} -h '' -p 55439`,
      "-w",
      "start",
    ]);
    live = true;
    const { Client } = require(join(cwd, "node_modules/pg"));
    const c = new Client({
      host: dir,
      port: 55439,
      user: "fixture",
      database: "postgres",
    });
    await c.connect();
    try {
      await c.query("CREATE DATABASE " + db);
    } finally {
      await c.end();
    }
    await run(
      "npm",
      ["test"],
      cwd,
      safeEnv({
        TEST_DATABASE_URL: `postgresql://fixture@localhost:55439/${db}?host=${encodeURIComponent(dir)}`,
      }),
      join(d, "frontend-tests.log"),
    );
    const log = fs.readFileSync(join(d, "frontend-tests.log"), "utf8");
    assert.match(log, /# skipped 0\b/);
    assert.match(log, /# fail 0\b/);
    console.log(log.match(/# pass \d+/)[0]);
  } finally {
    if (live) pg("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
    fs.rmSync(dir, { recursive: true });
  }
}
async function main() {
  guard();
  const op = process.argv[2];
  if (op === "regression") {
    assert.equal(process.argv[3], "--frontend");
    return regression(process.argv[4]);
  }
  if (op === "migration-rehearsal") {
    const log = join(control(), "rehearsal.json");
    await run(
      process.execPath,
      [
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "scripts/rehearse-temporal.mjs",
      ],
      B,
      safeEnv(tools()),
      log,
    );
    assert.deepEqual(
      JSON.parse(fs.readFileSync(log)),
      JSON.parse(
        fs.readFileSync(
          join(B, "handoff/phase-3b/evidence/parity/migration.json"),
        ),
      ),
    );
    return console.log("Synthetic rehearsal matches baseline");
  }
  assert(
    ["readiness", "contracts", "five-ranks", "failures-and-restart"].includes(
      op,
    ),
  );
  await command(op);
}
if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url))
  main().catch((e) => {
    console.error("Verification failed:", e.name);
    process.exitCode = 1;
  });
