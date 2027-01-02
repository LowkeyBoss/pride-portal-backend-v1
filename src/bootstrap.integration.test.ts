/**
 * Disposable MongoDB coverage for the separated database and Owner stages.
 * Every identity, password, and database in this file is synthetic.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db, Document } from "mongodb";
import { getMongoClient } from "@/db/mongo";
import { generateTotp } from "@/lib/bootstrap-mfa";
import { createBootstrapAccessToken } from "@/lib/bootstrap-mfa";
import { getBootstrapTarget } from "@/lib/bootstrap-target";
import { verifyPassword } from "@/lib/password-hasher.js";
import {
  API,
  call,
  describeResult,
  loginAs,
  parseSetCookies,
  randomPassword,
  startTestDatabase,
  type Cookies,
} from "@/test-harness";

const db = await startTestDatabase({ requireTransactions: true, requireLoopback: true });
const mongoReady = db.ready;
if (process.env.CI && !mongoReady) {
  throw new Error("Bootstrap integration tests require a disposable loopback replica set in CI.");
}
const TEST_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const ENV = process.env as Record<string, string | undefined>;
const saved = { ...ENV };
function invalidTotp(): string {
  const valid = generateTotp(TEST_SECRET);
  return valid === "000000" ? "000001" : "000000";
}

const BOOTSTRAP_KEYS = [
  "BOOTSTRAP_ENABLED",
  "BOOTSTRAP_EXECUTION_ENABLED",
  "BOOTSTRAP_APPROVAL_REFERENCE",
  "BOOTSTRAP_MFA_SECRET",
  "BOOTSTRAP_ALLOW_PRODUCTION",
  "BOOTSTRAP_ALLOW_LOCAL",
] as const;

beforeAll(() => {
  ENV.BOOTSTRAP_ENABLED = "true";
  ENV.BOOTSTRAP_EXECUTION_ENABLED = "true";
  ENV.BOOTSTRAP_APPROVAL_REFERENCE = "disposable-staged-integration-test";
  ENV.BOOTSTRAP_MFA_SECRET = TEST_SECRET;
  delete ENV.BOOTSTRAP_ALLOW_PRODUCTION;
  delete ENV.BOOTSTRAP_ALLOW_LOCAL;
});

afterAll(async () => {
  await db.stop();
  for (const key of BOOTSTRAP_KEYS) {
    if (saved[key] === undefined) delete ENV[key];
    else ENV[key] = saved[key];
  }
});

async function rawDb(): Promise<Db> {
  return (await getMongoClient()).db(ENV.MONGODB_DB!);
}

async function snapshot(database: Db): Promise<Record<string, unknown>> {
  const rows = await database.listCollections({}, { nameOnly: true }).toArray();
  const names = rows.map((row) => row.name).filter((name): name is string => typeof name === "string").sort();
  const result: Record<string, unknown> = {};
  for (const name of names) {
    result[name] = {
      count: await database.collection(name).countDocuments({}),
      indexes: (await database.collection(name).listIndexes().toArray()).map((index) => ({
        name: index.name,
        key: index.key,
      })),
    };
  }
  return result;
}

async function unlock(): Promise<Cookies> {
  const { POST } = await import("@/app/api/bootstrap/access/route");
  const result = await call(POST, "POST", "/api/bootstrap/access", {
    origin: API,
    headers: { "X-Requested-With": "XMLHttpRequest" },
    body: { mfaCode: generateTotp(TEST_SECRET) },
  });
  expect(result.status, describeResult(result)).toBe(200);
  const cookies = parseSetCookies(result.res);
  return { ph_bootstrap_access: cookies.ph_bootstrap_access };
}

async function plan(cookies: Cookies) {
  const { GET } = await import("@/app/api/bootstrap/plan/route");
  return call(GET, "GET", "/api/bootstrap/plan", {
    origin: API,
    cookies,
    headers: { "X-Requested-With": "XMLHttpRequest" },
  });
}

async function initialize(cookies: Cookies, body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/bootstrap/initialize/route");
  return call(POST, "POST", "/api/bootstrap/initialize", {
    origin: API,
    cookies,
    headers: { "X-Requested-With": "XMLHttpRequest" },
    body,
  });
}

async function execute(cookies: Cookies, body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/bootstrap/execute/route");
  return call(POST, "POST", "/api/bootstrap/execute", {
    origin: API,
    cookies,
    headers: { "X-Requested-With": "XMLHttpRequest" },
    body,
  });
}

describe.runIf(mongoReady)("separated private bootstrap workflow", () => {
  it("initializes missing schema, preserves fixtures, and creates exactly one policy-compliant Owner", async () => {
    const database = await rawDb();
    await database.createCollection("staffAccounts");
    await database.collection("staffAccounts").createIndex(
      { username: 1 }, { name: "username_uq", unique: true },
    );
    await database.collection<Document & { _id: string }>("staffAccounts").insertOne({
      _id: "existing-staff-fixture",
      username: "taken-user",
      staffCode: "PH-0001",
      rank: "junior_mod",
      status: "active",
      archivedAt: null,
      passwordHash: "synthetic-fixture-not-used-for-login",
    });
    await database.createCollection("test");
    await database.collection<Document & { _id: string }>("test").insertOne({ _id: "preserved-fixture", value: 42 });
    await database.collection("test").createIndex({ value: 1 }, { name: "preserved_idx" });
    await database.createCollection("loginEvents");
    await database.collection<Document & { _id: string }>("loginEvents").insertOne({
      _id: "preserved-login-fixture",
      staffId: null,
      identifier: "synthetic@example.test",
      success: false,
      reason: "unknown_account",
      createdAt: new Date(),
    });

    const cookies = await unlock();
    const beforePlan = await snapshot(database);
    const initial = await plan(cookies);
    expect(initial.status, describeResult(initial)).toBe(200);
    expect(initial.body).toMatchObject({
      readOnly: true,
      canInitialize: true,
      canCreateOwner: true,
      preservedCollections: ["test"],
    });
    expect(initial.body.schemaDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(initial.body.initialization).toBeNull();
    expect((initial.body.missingCollections as string[]).length).toBeGreaterThan(0);
    expect(initial.body.documentCounts).toMatchObject({ test: 1, loginEvents: 1 });
    expect(await snapshot(database)).toEqual(beforePlan);

    const identity = {
      username: "disposable-owner",
      displayName: "Disposable Owner",
      email: "disposable-owner@example.test",
    };
    const password = randomPassword();
    const initialBinding = {
      planDigest: initial.body.planDigest,
      schemaDigest: initial.body.schemaDigest,
      catalogDigest: initial.body.catalogDigest,
    };

    // The old combined endpoint is now fail-closed before initialization.
    const preInitialization = await execute(cookies, {
      ...identity,
      password,
      confirmPassword: password,
      ...initialBinding,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(preInitialization.status).toBe(409);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(0);
    expect(await database.collection("bootstrapRuns").countDocuments({})).toBe(0);

    const invalidMfa = await initialize(cookies, {
      ...initialBinding,
      mfaCode: invalidTotp(),
    });
    expect(invalidMfa.status).toBe(401);
    expect(await database.collection("bootstrapInitializations").countDocuments({})).toBe(0);

    const staleInitialization = await initialize(cookies, {
      ...initialBinding,
      planDigest: "0".repeat(64),
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(staleInitialization.status).toBe(409);
    expect(await database.collection("bootstrapInitializations").countDocuments({})).toBe(0);

    const initialized = await initialize(cookies, {
      ...initialBinding,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(initialized.status, describeResult(initialized)).toBe(200);
    expect(initialized.body).toMatchObject({ ok: true, status: "completed" });
    const initializationId = (initialized.body.run as { id: string }).id;
    expect(initialized.body.schemaDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(initialized.body.planDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(0);

    const verified = await plan(cookies);
    expect(verified.status, describeResult(verified)).toBe(200);
    expect(verified.body).toMatchObject({
      canInitialize: true,
      canCreateOwner: true,
      missingCollections: [],
      initialization: { id: initializationId, status: "completed" },
    });
    expect((verified.body.indexes as { missing: unknown[] }).missing).toEqual([]);
    expect(verified.body.schemaDigest).toBe(initialized.body.schemaDigest);
    expect(verified.body.planDigest).toBe(initialized.body.planDigest);

    // Existing documents, matching indexes, and the explicitly preserved
    // collection survive both stages unchanged.
    expect(await database.collection<Document & { _id: string }>("test").findOne({ _id: "preserved-fixture" })).toMatchObject({ value: 42 });
    expect(await database.collection("test").indexExists("preserved_idx")).toBe(true);
    expect(await database.collection<Document & { _id: string }>("staffAccounts").findOne({ _id: "existing-staff-fixture" })).toMatchObject({ username: "taken-user" });
    expect(await database.collection("staffAccounts").indexExists("username_uq")).toBe(true);
    expect(await database.collection<Document & { _id: string }>("loginEvents").findOne({ _id: "preserved-login-fixture" })).toMatchObject({ identifier: "synthetic@example.test" });

    // Completed initialization retries are idempotent and do not create an Owner.
    const repeated = await initialize(cookies, {
      runId: initializationId,
      originalPlanDigest: initial.body.planDigest,
      planDigest: initialized.body.planDigest,
      schemaDigest: initialized.body.schemaDigest,
      catalogDigest: initial.body.catalogDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(repeated.status, describeResult(repeated)).toBe(200);
    expect((repeated.body.run as { id: string }).id).toBe(initializationId);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(0);

    const completedInvalidMfa = await initialize(cookies, {
      runId: initializationId,
      schemaDigest: initialized.body.schemaDigest,
      catalogDigest: initial.body.catalogDigest,
      mfaCode: invalidTotp(),
    });
    expect(completedInvalidMfa.status).toBe(401);
    const completedStale = await initialize(cookies, {
      runId: initializationId,
      planDigest: "0".repeat(64),
      catalogDigest: initial.body.catalogDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(completedStale.status).toBe(409);

    const ownerBinding = {
      initializationId,
      schemaDigest: initialized.body.schemaDigest,
      catalogDigest: initial.body.catalogDigest,
      planDigest: verified.body.planDigest,
    };
    const ownerBody = {
      ...identity,
      password,
      confirmPassword: password,
      ...ownerBinding,
      mfaCode: generateTotp(TEST_SECRET),
    };
    const weak = await execute(cookies, { ...ownerBody, password: "short", confirmPassword: "short" });
    expect(weak.status).toBe(400);
    const duplicate = await execute(cookies, { ...ownerBody, username: "taken-user" });
    expect(duplicate.status).toBe(409);
    const staleOwner = await execute(cookies, { ...ownerBody, planDigest: "0".repeat(64) });
    expect(staleOwner.status).toBe(409);
    const wrongCatalog = await execute(cookies, { ...ownerBody, catalogDigest: "0".repeat(64) });
    expect(wrongCatalog.status).toBe(409);
    const invalidOwnerMfa = await execute(cookies, { ...ownerBody, mfaCode: invalidTotp() });
    expect(invalidOwnerMfa.status).toBe(401);
    expect(await database.collection("bootstrapRuns").countDocuments({})).toBe(0);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(0);

    // A cookie for another target cannot be replayed against this target.
    const target = getBootstrapTarget("execution");
    const wrongTargetCookies = {
      ph_bootstrap_access: createBootstrapAccessToken(`${target.fingerprint}-wrong`).token,
    };
    const wrongTarget = await execute(wrongTargetCookies, ownerBody);
    expect(wrongTarget.status).toBe(401);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(0);

    const created = await execute(cookies, ownerBody);
    expect(created.status, describeResult(created)).toBe(200);
    expect(created.body.status).toBe("completed");
    expect(created.body.owner).toMatchObject({ username: identity.username, mustChangePassword: true });
    expect(created.text).not.toContain(password);
    const owner = await database.collection("staffAccounts").findOne({ rank: "owner" });
    expect(owner).toBeTruthy();
    expect(owner!.mustChangePassword).toBe(true);
    expect(owner!.status).toBe("active");
    expect(await verifyPassword(password, owner!.passwordHash)).toBe(true);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner", archivedAt: null })).toBe(1);
    expect(await database.collection("staffAccounts").countDocuments({})).toBe(2);
    const createdRun = created.body.run as { id: string };
    const run = await database.collection<Document & { _id: string }>("bootstrapRuns").findOne({ _id: createdRun.id });
    expect(run).toMatchObject({ status: "completed", passwordHash: null, initializationId });
    expect(JSON.stringify(run)).not.toContain(password);

    const retried = await execute(cookies, {
      runId: createdRun.id,
      catalogDigest: initial.body.catalogDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(retried.status, describeResult(retried)).toBe(200);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(1);
    const differentIdentity = await execute(cookies, {
      ...ownerBody,
      username: "another-owner",
      email: "another-owner@example.test",
    });
    expect(differentIdentity.status).toBe(409);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(1);

    // The created identity uses the ordinary login and first-login password
    // change flow, not a bootstrap-only authentication path.
    const firstLogin = await loginAs(identity.username, password, { origin: API });
    expect(firstLogin.status).toBe(200);
    expect(firstLogin.body.mustChangePassword).toBe(true);
    const nextPassword = randomPassword();
    const { POST: changePassword } = await import("@/app/api/auth/password/route");
    const changed = await call(changePassword, "POST", "/api/auth/password", {
      origin: API,
      cookies: firstLogin.cookies,
      csrf: firstLogin.csrf,
      body: { current: password, next: nextPassword },
    });
    expect(changed.status, describeResult(changed)).toBe(200);
    expect((await loginAs(identity.username, password, { origin: API })).status).toBe(401);
    const newPasswordLogin = await loginAs(identity.username, nextPassword, { origin: API });
    expect(newPasswordLogin.status).toBe(200);
    expect(newPasswordLogin.body.mustChangePassword).toBe(false);

    // Even an archived additional Owner invalidates a completed retry; the
    // workflow never resurrects or replaces an existing identity.
    await database.collection<Document & { _id: string }>("staffAccounts").insertOne({
      _id: "archived-owner-fixture",
      username: "archived-owner-fixture",
      staffCode: "PH-9999",
      rank: "owner",
      status: "disabled",
      archivedAt: new Date(),
    });
    const additionalOwner = await execute(cookies, {
      runId: createdRun.id,
      catalogDigest: initial.body.catalogDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(additionalOwner.status).toBe(409);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(2);

    // Drift remains visible and read-only; no unexpected object is adopted.
    await database.collection<Document & { _id: string }>("unexpected_fixture").insertOne({ _id: "fixture", value: 1 });
    const beforeDrift = await snapshot(database);
    const drift = await plan(cookies);
    expect(drift.status, describeResult(drift)).toBe(200);
    expect(drift.body.blockingReasons).toEqual(expect.arrayContaining([
      "active_owner_exists",
      "owner_accounts_present",
      "unexpected_collections",
      "unexpected_data",
    ]));
    expect(drift.body.unexpectedCollections).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "unexpected_fixture", documentCount: 1 }),
    ]));
    expect(await snapshot(database)).toEqual(beforeDrift);
  });
});
