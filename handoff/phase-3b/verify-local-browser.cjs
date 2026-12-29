// One-shot local integration test. Both TLS origins are reserved .test names.
// No operator URL or database input is accepted. No passwords, cookies, storage,
// request bodies, page content or raw Next.js logs are printed or persisted.
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const { execFileSync, fork } = require("node:child_process");
const { createRequire } = require("node:module");
const { resolve, join, dirname } = require("node:path");
const { readdirSync, existsSync } = require("node:fs");
const assert = require("node:assert/strict");
const clientHost = "portal.pride-frontend.test";
const apiHost = "api.pride-backend.test";
const origin = "https://" + clientHost;
const api = "https://" + apiHost;
const fresh = () => {
  let s;
  do {
    s = randomBytes(24).toString("base64url");
  } while (!/[a-z]/i.test(s) || !/[0-9]/.test(s));
  return s;
};

async function serve() {
  const https = require("node:https");
  const dir = process.cwd();
  const hostname = process.argv[3];
  assert.ok(process.send && [clientHost, apiHost].includes(hostname));
  if (hostname === apiHost) {
    assert.ok(/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(process.env.MONGODB_URI));
    assert.ok(/^local-staff-test-[a-f0-9-]+$/.test(process.env.MONGODB_DB));
  }
  const next = createRequire(join(dir, "package.json"))("next");
  const app = next({ dir, dev: false, hostname, port: 443 });
  const handler = app.getRequestHandler();
  await app.prepare();
  const pem = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-nodes",
      "-newkey",
      "rsa:2048",
      "-days",
      "1",
      "-subj",
      `/CN=${hostname}`,
      "-addext",
      `subjectAltName=DNS:${hostname}`,
      "-keyout",
      "-",
      "-out",
      "-",
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const server = https.createServer({ key: pem, cert: pem }, (req, res) => {
    // Test-only listeners: reject anything other than the local browser.
    if (req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== hostname) {
      res.writeHead(403);
      res.end();
      return;
    }
    handler(req, res);
  });
  server.listen(0, "0.0.0.0", () => process.send({ port: server.address().port }));
  process.on("disconnect", () => {
    server.close();
    process.exit(0);
  });
}

const staff = [
  ["owner", "Owner", "Test Owner", "test.owner"],
  ["admin", "Administrator", "Test Admin", "test.admin"],
  ["senior_mod", "Senior Moderator", "Test Senior Moderator", "test.senior_moderator"],
  ["moderator", "Moderator", "Test Moderator", "test.moderator"],
  ["junior_mod", "Junior Moderator", "Test Junior Moderator", "test.junior_moderator"],
];

let stage = "initialization";
const events = [];
async function main() {
  const { chromium } = require("playwright-core");
  const executablePath = process.env.CHROMIUM_PATH || chromium.executablePath();
  const libDir = dirname(executablePath);
  assert.ok(existsSync(executablePath), "Set CHROMIUM_PATH to a local Chromium executable.");
  assert.ok(
    process.env.MONGOMS_SYSTEM_BINARY && existsSync(process.env.MONGOMS_SYSTEM_BINARY),
    "Set MONGOMS_SYSTEM_BINARY to a local mongod.",
  );
  process.env.MONGOMS_RUNTIME_DOWNLOAD = "false";
  const [backend, frontend] = process.argv.slice(2).map((v) => resolve(v));
  for (const dir of [backend, frontend]) {
    assert.ok(existsSync(join(dir, ".next/BUILD_ID")));
    assert.ok(!readdirSync(dir).some((f) => f.startsWith(".env") && f !== ".env.example"));
  }
  assert.ok(!process.env.TEST_MONGODB_URI && !process.env.MONGODB_URI && !process.env.DATABASE_URL);
  const local = createRequire(join(backend, "package.json"));
  const { MongoMemoryReplSet } = local("mongodb-memory-server");
  const { MongoClient } = local("mongodb");
  const { hashPassword, verifyPassword } = local("./src/lib/password-hasher.js");
  const memory = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  const uri = memory.getUri();
  assert.ok(/^mongodb:\/\/127\.0\.0\.1:\d+\//.test(uri));
  const name = `local-staff-test-${randomUUID()}`;
  const mongo = new MongoClient(uri);
  let browser;
  const children = [];
  function start(dir, hostname, env = {}) {
    return new Promise((resolve, reject) => {
      const child = fork(__filename, ["serve", hostname], {
        cwd: dir,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          NODE_ENV: "production",
          NEXT_TELEMETRY_DISABLED: "1",
          ...env,
        },
      });
      children.push(child);
      child.stdout.on("data", (chunk) => {
        const text = String(chunk);
        if (hostname === apiHost) {
          for (const m of text.matchAll(/"route":"(\/api\/[a-z/\-]+)","method":"(\w+)","status":(\d+)/g)) {
            events.push(`${m[2]} ${m[1]} ${m[3]}`);
          }
        }
      });
      child.stderr.on("data", (chunk) => {
        if (/error/i.test(chunk)) events.push("server diagnostic");
      });
      const timer = setTimeout(() => reject(new Error("startup timeout")), 30000);
      child.once("message", (m) => {
        clearTimeout(timer);
        resolve(m.port);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("server exit"));
      });
    });
  }
  try {
    await mongo.connect();
    const db = mongo.db(name);
    const accounts = db.collection("staffAccounts");
    assert.equal(await accounts.countDocuments({}), 0);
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
    stage = "temporary HTTPS listeners";
    const [front, back] = await Promise.all([
      start(frontend, clientHost),
      start(backend, apiHost, {
        MONGODB_URI: uri,
        MONGODB_DB: name,
        AUTH_SECRET: randomBytes(48).toString("hex"),
        CORS_ORIGINS: origin + "/",
        COOKIE_SAMESITE: "none",
      }),
    ]);
    stage = "Chromium startup";
    browser = await chromium.launch({
      executablePath,
      headless: true,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, LD_LIBRARY_PATH: `${libDir}/lib:${libDir}` },
      args: [
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--no-proxy-server",
        `--host-resolver-rules=MAP ${clientHost} 127.0.0.1:${front}, MAP ${apiHost} 127.0.0.1:${back}, MAP * ~NOTFOUND`,
      ],
    });
    console.log(
      "Chromium",
      browser.version(),
      "MongoDB",
      (await db.admin().serverInfo()).version,
      "isolated build test",
    );
    const temporaryFingerprints = new Set();
    const pageErrors = [];
    const rememberUnique = (value) => {
      assert.ok(value.length >= 24 && /[a-z]/i.test(value) && /[0-9]/.test(value));
      const digest = createHash("sha256").update(value).digest("hex");
      assert.ok(!temporaryFingerprints.has(digest));
      temporaryFingerprints.add(digest);
    };
    rememberUnique(ownerTemp);
    const apiCall=(page,path,method='GET',data,headers={})=>page.evaluate(async ({url,method,data,headers})=>{
      const r=await fetch(url,{method,credentials:'include',headers:{'X-Requested-With':'XMLHttpRequest',...(data?{'Content-Type':'application/json'}:{}),...headers},body:data?JSON.stringify(data):undefined});return {status:r.status,body:await r.json()};
    },{url:api+'/api/'+path,method,data,headers});
    async function login(person, temp) {
      const [rank, , displayName, username] = person;
      stage = "login page " + rank;
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 1024 },
        serviceWorkers: "block",
      });
      // Refuse any build-time URL other than the two test endpoints.
      await context.route("**/*", (route) => {
        const host = new URL(route.request().url()).origin;
        return [origin, api].includes(host) ? route.continue() : route.abort("blockedbyclient");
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
          events.push("test request failed " + (req.failure()?.errorText?.split(" ")[0] || "unknown"));
      });
      const initial = page.waitForResponse((r) => r.url() === api + "/api/auth/session");
      await page.goto(origin + "/");
      const first = await initial;
      assert.equal(first.status(), 200);
      assert.equal((await first.json()).authenticated, false);
      await page.locator("#identifier").waitFor();
      assert.ok((await page.locator("label[for=identifier]").textContent()).startsWith("Username"));
      if (rank === "owner") {
        stage = "anonymous deep link";
        await page.goto(origin + "/dashboard/management");
        await page.waitForURL(origin + "/");
        await page.locator("#identifier").waitFor();
        assert.equal(await page.locator("main#main").count(), 0);
        stage = "invalid account";
        const invalid = page.waitForResponse(
          (r) => r.url() === api + "/api/auth/login" && r.request().method() === "POST",
        );
        await page.locator("#identifier").fill("missing.staff");
        await page.locator("#password").fill(fresh());
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        assert.equal((await invalid).status(), 401);
        await page.locator("form [role=alert]").first().waitFor();
      }
      stage = "temporary sign-in " + rank;
      await page.locator("#identifier").fill(username);
      await page.locator("#password").fill(temp);
      const loginResponse = page.waitForResponse(
        (r) => r.url() === api + "/api/auth/login" && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      const signed = await loginResponse;
      assert.equal(signed.status(), 200);
      const sessionCookie = (await context.cookies(api)).find((c) => c.name === "ph_session");
      assert.ok(sessionCookie && sessionCookie.secure && sessionCookie.httpOnly && sessionCookie.sameSite === "None");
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
        assert.ok(!(await context.cookies(api)).some((c) => c.name === "ph_session"));
        await page.locator("#identifier").fill(username);
        await page.locator("#password").fill(temp);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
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
      assert.ok(calls.every((path) => ["/auth/login", "/auth/session", "/auth/logout"].includes(path)));
      await page.locator("#gate-confirm").fill(replacement);
      const offset = calls.length;
      await page.getByRole("button", { name: "Save and continue" }).click();
      await page.waitForURL(origin + "/dashboard", { timeout: 15000 });
      await page.locator("main#main h1").first().waitFor();
      assert.ok((await page.locator("body").textContent()).includes("Signed in as " + displayName));
      assert.ok(!(await page.evaluate(() => document.cookie.includes("ph_session="))));
      assert.deepEqual(calls.slice(offset, offset + 3), ["/auth/password", "/auth/session", "/permissions/effective"]);
      const changed = (await context.cookies(api)).find((c) => c.name === "ph_session");
      assert.ok(changed && changed.value !== sessionCookie.value && changed.httpOnly);
      assert.ok(
        !(await page.evaluate(
          ([a, b]) => [a, b].some((v) => JSON.stringify([localStorage, sessionStorage]).includes(v)),
          [temp, replacement],
        )),
      );
      const account = await accounts.findOne({ username });
      assert.equal(account.rank, rank);
      assert.equal(account.mustChangePassword, false);
      assert.equal(account.tokenVersion, 2);
      assert.ok(await verifyPassword(replacement, account.passwordHash));
      assert.ok(!(await verifyPassword(temp, account.passwordHash)));
      stage = "dashboard refresh " + rank;
      await page.reload();
      await page.locator("main#main h1").first().waitFor();
      await signOut(page, context);
      stage = "retired temporary password " + rank;
      await page.locator("#identifier").fill(username);
      await page.locator("#password").fill(temp);
      const rejected = page.waitForResponse(
        (r) => r.url() === api + "/api/auth/login" && r.request().method() === "POST",
      );
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      assert.equal((await rejected).status(), 401);
      await page.locator("form [role=alert]").first().waitFor();
      assert.ok(!(await context.cookies(api)).some((c) => c.name === "ph_session"));
      stage = "returning staff login " + rank;
      await page.locator("#identifier").fill(username);
      await page.locator("#password").fill(replacement);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await page.waitForURL(origin + "/dashboard", { timeout: 15000 });
      await page.locator("main#main h1").first().waitFor();
      assert.ok((await page.locator("body").textContent()).includes("Signed in as " + displayName));
      assert.equal(await page.locator("#gate-current").count(), 0);
      stage='policy and date APIs '+rank;
      const rights=(await apiCall(page,'permissions/effective')).body.permissions;
      assert.ok(Array.isArray(rights));assert.equal(rights.includes('manage:staff_termination'),rank==='owner');
      const ownerRow=await accounts.findOne({rank:'owner'});
      assert.equal((await apiCall(page,'permissions')).status,rank==='owner'?200:403);
      assert.equal((await apiCall(page,'applications/submissions')).status,['admin','owner'].includes(rank)?200:403);
      if(rank==='junior_mod'){
        assert.equal((await apiCall(page,'staff/'+ownerRow._id)).status,403);
        const basic=(await apiCall(page,'staff')).body.staff.find(r=>r.id===ownerRow._id);
        assert.ok(basic.displayName&&!('email' in basic)&&!('birthday' in basic)&&!('statistics' in basic));
        assert.equal((await apiCall(page,'applications/submissions')).status,403);
      }
      assert.equal((await apiCall(page,'audit?limit=1')).status,rights.includes('view:audit')?200:403);
      if(rank!=='owner')assert.equal((await apiCall(page,'changelogs?id=test-missing','DELETE')).status,403);
      const myId=account._id;
      const profile=(await apiCall(page,'staff/'+myId)).body.staff;
      assert.equal(profile.birthday,'02-29-2000');
      if(rank==='owner'){
        const added=await apiCall(page,'calendar-events','POST',{title:'Civil day rehearsal',type:'meeting',start:'02-29-2028',allDay:true});assert.equal(added.status,201);
        const log=await apiCall(page,'changelogs','POST',{title:'Rehearsal',description:'Isolated release',precision:'date',recordedAt:'02-29-2028',status:'published'});assert.equal(log.status,201);
        assert.equal((await apiCall(page,'changelogs','PATCH',{id:log.body.entry.id,status:'archived'})).status,200);
        assert.equal((await apiCall(page,'changelogs?id='+log.body.entry.id,'DELETE')).status,200);
      }
      assert.ok((await apiCall(page,'calendar-events')).body.events.some(e=>e.start==='02-29-2028'&&e.allDay===true));
      const showsSince=async(text)=>{await page.goto(origin+'/dashboard/profile');await page.locator('main').getByText(new RegExp(text)).first().waitFor();};
      await showsSince('02-29-2024');
      const preference=await apiCall(page,'settings','PUT',{dateFormat:'DD-MM-YYYY'});
      assert.equal(preference.status,200);
      assert.equal((await apiCall(page,'settings')).body.dateFormat,'DD-MM-YYYY');
      assert.equal((await apiCall(page,'staff/'+myId)).body.staff.birthday,'02-29-2000');
      await showsSince('29-02-2024');
      await page.goto(origin+'/dashboard/settings?section=interface');
      const chooser=page.getByRole('combobox',{name:'Date format'});await chooser.waitFor();
      await chooser.click();const savedDate=page.waitForResponse(r=>r.url()===api+'/api/settings'&&r.request().method()==='PUT');
      await page.getByRole('listbox',{name:'Date format'}).getByText('YYYY-MM-DD',{exact:true}).click();assert.equal((await savedDate).status(),200);
      assert.equal((await apiCall(page,'settings')).body.dateFormat,'YYYY-MM-DD');
      await showsSince('2024-02-29');
      console.log('PASS',rank,'same leap day rendered in all three chosen formats; canonical profile value unchanged');
      if(rights.includes('view:audit')){assert.match((await apiCall(page,'audit?limit=1')).body.items[0].createdAt,/^\d{4}-\d\d-\d\dT.*Z$/);await page.goto(origin+'/dashboard/audit');await page.locator('main ol li button').first().waitFor();}
      await page.goto(origin+'/dashboard/settings?section=account');
      await page.locator('#st-birthday').waitFor();assert.equal(await page.locator('#st-birthday').inputValue(),'2000-02-29');
      await page.locator('#st-email').fill(rank+'@example.test');
      const save=page.waitForResponse(r=>r.url()===api+'/api/staff/'+myId&&r.request().method()==='PATCH');
      await page.getByRole('button',{name:'Save changes',exact:true}).first().click();assert.equal((await save).status(),200);
      assert.equal((await apiCall(page,'staff/'+myId)).body.staff.email,rank+'@example.test');
      console.log('PASS',rank,'effective policy, direct authorization, UTC-independent birthday, settings persistence and profile edit');
      stage = "management " + rank;
      await page.goto(origin + "/dashboard/management");
      if (rank === "owner" || rank === "admin") {
        const button = page.getByRole("button", { name: "Add staff member" });
        await button.waitFor();
        assert.ok(await button.isEnabled());
      } else {
        await page.getByText("This area is restricted", { exact: true }).waitFor();
        assert.equal(await page.getByRole("button", { name: "Add staff member" }).count(), 0);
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
      await page.locator('button[aria-label="Log out"]:visible').first().click();
      await page.locator("#identifier").waitFor();
      assert.ok(!(await context.cookies(api)).some((c) => c.name === "ph_session"));
    }
    async function logout({ page, context }) {
      await signOut(page, context);
      await context.close();
    }
    async function add({ page }, person) {
      const [rank, label, displayName, username] = person;
      stage = "create " + rank;
      await page.goto(origin+"/dashboard/management");
      await page.getByRole("button", { name: "Add staff member" }).click();
      await page.locator("#add-display").fill(displayName);
      await page.locator("#add-username").fill(username);
      await page.locator("#add-du").waitFor();
      assert.ok(!(await page.locator("#add-du").inputValue()) && !(await page.locator("#add-did").inputValue()));
      assert.match(await page.locator("#add-since").inputValue(), /^\d{2}-\d{2}-\d{4}$/);
      const select = page.getByRole("dialog").getByRole("combobox", { name: "Rank" });
      await select.click();
      const options = page.getByRole("listbox", { name: "Rank" });
      await options.waitFor();
      assert.equal(await options.getByText("Owner", { exact: true }).count(), 0);
      if (rank !== "admin") assert.equal(await options.getByText("Administrator", { exact: true }).count(), 0);
      await options.getByText(label, { exact: true }).click();
      if (rank === "admin") {
        await page.locator("#add-bday").fill("04-31");
        await page.locator("#add-since").fill("2024-02-29");
        await page.getByRole("button", { name: "Create account" }).click();
        await page.locator("#add-since[aria-invalid=true]").waitFor();
        assert.equal(await page.locator("#add-bday").getAttribute("aria-invalid"), "true");
      }
      await page.locator("#add-bday").fill("02-29-2000");
      await page.locator("#add-since").fill("02-29-2024");
      await page.getByRole("button", { name: "Generate", exact: true }).click();
      const post = page.waitForResponse((r) => r.url() === api + "/api/staff" && r.request().method() === "POST");
      await page.getByRole("button", { name: "Create account" }).click();
      const response = await post;
      assert.equal(response.status(), 201);
      assert.deepEqual(Object.keys(await response.json()).sort(), ["modId", "staff"]);
      const issued = page.locator("#issued-password");
      await issued.waitFor();
      assert.ok(!(await issued.inputValue()));
      await page.getByRole("button", { name: "Reveal", exact: true }).click();
      const temp = await issued.inputValue();
      rememberUnique(temp);
      await page.getByRole("button", { name: "Done", exact: true }).click();
      assert.equal(await issued.count(), 0);
      assert.ok(!(await page.evaluate((v) => JSON.stringify([localStorage, sessionStorage]).includes(v), temp)));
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
      console.log("PASS Add Staff", displayName, "no Discord/email; dates, private handoff and stored hash verified");
      return temp;
    }
    const owner = await login(staff[0], ownerTemp);
    const adminTemp = await add(owner, staff[1]);
    const admin = await login(staff[1], adminTemp);
    stage='test permission revision against existing Admin session';
    const target=(await accounts.findOne({rank:'admin'}))._id;
    const key='manage:staff_termination';
    const grant=async(scope,target,effect,permission=key)=>{const rev=(await apiCall(owner.page,'permissions')).body.revision;assert.equal((await apiCall(owner.page,'permissions','PUT',{scope,target,permission,effect},{'If-Match':rev})).status,200);};
    const allowed=async()=>(await apiCall(admin.page,'permissions/effective')).body.permissions.includes(key);
    await grant('rank','admin','allow');assert.equal(await allowed(),true);
    await grant('user',target,'deny');assert.equal(await allowed(),false);
    await grant('user',target,'allow');assert.equal(await allowed(),true);
    assert.equal((await apiCall(admin.page,'staff/administration','PATCH',{action:'remove',staffId:(await accounts.findOne({rank:'owner'}))._id,reason:'synthetic reference'})).status,403);
    await grant('rank','admin','deny');assert.equal(await allowed(),false);
    console.log('PASS all-Admin and selected-Admin policy changes applied to existing session; Owner target refused');
    await owner.page.goto(origin+'/dashboard/tools/permissions');await owner.page.getByText('Latest policy changes',{exact:true}).waitFor();
    for (const person of staff.slice(2)) {
      await admin.page.bringToFront();
      const temp = await add(admin, person);
      const active=await login(person,temp);
      if(person[0]==='senior_mod'){
        const senior=(await accounts.findOne({rank:'senior_mod'}))._id;
        const review='view:application_submissions';
        await grant('rank','senior_mod','deny',review);await grant('user',senior,'allow',review);
        assert.equal((await apiCall(active.page,'applications/submissions')).status,200);
        assert.equal((await apiCall(active.page,'staff/'+target+'/applications')).status,403);
        await grant('user',senior,'deny',review);assert.equal((await apiCall(active.page,'applications/submissions')).status,403);
        console.log('PASS Senior individual review allow overrides rank deny; history remains forbidden; review revoked on the same browser session');
      }
      await logout(active);
    }
    await admin.page.bringToFront();
    await logout(owner);
    await logout(admin);
    stage = "audit and final counts";
    assert.equal(await accounts.countDocuments({}), 5);
    assert.equal(await accounts.countDocuments({ rank: "owner", archivedAt: null }), 1);
    assert.equal(await db.collection("auditLogs").countDocuments({ action: "staff.created" }), 4);
    assert.equal(await db.collection("auditLogs").countDocuments({ action: "auth.password_changed" }), 5);
    assert.equal(await db.collection("staffSessions").countDocuments({ revokedAt: null }), 0);
    assert.equal(temporaryFingerprints.size, 5);
    assert.deepEqual(pageErrors, []);
    console.log(
      "PASS 5 unique temporary credentials; 1 isolated Owner, 4 creation and 5 password-change audits, 0 active sessions, 0 page errors.",
    );
  } finally {
    if (browser) await browser.close();
    for (const child of children) if (child.connected) child.disconnect();
    await mongo.close();
    await memory.stop();
  }
}
if (process.argv[2] === "serve") serve().catch(() => process.exit(2));
else
  main().catch((e) => {
    const line = String(e.stack || "")
      .split("\n")
      .find((l) => l.includes("verify-local-browser.cjs:"))
      ?.match(/verify-local-browser\.cjs:\d+/)?.[0];
    console.error("FAILED", stage, e.name, line, events.slice(-18));
    process.exitCode = 1;
  });
