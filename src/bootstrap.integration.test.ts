/**
 * Disposable MongoDB coverage for planning, MFA, Owner creation, and reconciliation.
 * No production URI or identity is used; the shared harness selects a fresh test DB.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db, Document } from "mongodb";
import { getMongoClient } from "@/db/mongo";
import { generateTotp } from "@/lib/bootstrap-mfa";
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
  ENV.BOOTSTRAP_APPROVAL_REFERENCE = "disposable-integration-test";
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
  const client = await getMongoClient();
  return client.db(ENV.MONGODB_DB!);
}

async function snapshot(database: Db): Promise<Record<string, unknown>> {
  const rows = await database.listCollections({}, { nameOnly: true }).toArray();
  const names = rows.map((row) => row.name).filter((name): name is string => typeof name === "string").sort();
  const result: Record<string, unknown> = {};
  for (const name of names) {
    const indexes = await database.collection(name).listIndexes().toArray();
    result[name] = {
      count: await database.collection(name).countDocuments({}),
      indexes: indexes.map((index) => ({ name: index.name, key: index.key })),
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
  expect(cookies.ph_bootstrap_access).toBeTruthy();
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

async function execute(
  cookies: Cookies,
  body: Record<string, unknown>,
) {
  const { POST } = await import("@/app/api/bootstrap/execute/route");
  return call(POST, "POST", "/api/bootstrap/execute", {
    origin: API,
    cookies,
    headers: { "X-Requested-With": "XMLHttpRequest" },
    body,
  });
}

describe.runIf(mongoReady)("private MongoDB bootstrap workflow", () => {
  it("plans read-only, preserves fixtures, creates one synthetic Owner, and reports later drift", async () => {
    const database = await rawDb();
    // Start with a partial, realistic disposable catalog. These fixtures are
    // synthetic and must survive every planning/execution operation unchanged.
    await database.createCollection("staffAccounts");
    await database.collection("staffAccounts").createIndex(
      { username: 1 },
      { name: "username_uq", unique: true },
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
    expect(initial.body.readOnly).toBe(true);
    expect(initial.body.canInitialize).toBe(true);
    const initialIndexes = initial.body.indexes as {
      missing: unknown[];
      existing: unknown[];
      preserved: unknown[];
    };
    expect((initial.body.missingCollections as string[]).length).toBeGreaterThan(0);
    expect(initialIndexes.missing.length).toBeGreaterThan(0);
    expect(initialIndexes.existing).toEqual(expect.arrayContaining([
      expect.objectContaining({ collection: "staffAccounts", name: "username_uq", kind: "existing" }),
    ]));
    expect(initial.body.preservedCollections).toEqual(["test"]);
    expect(initial.body.unexpectedCollections).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "test" }),
    ]));
    expect(initial.body.documentCounts).toMatchObject({ test: 1, loginEvents: 1 });
    expect(initialIndexes.preserved).toEqual(expect.arrayContaining([
      expect.objectContaining({ collection: "test", name: "preserved_idx", kind: "preserved" }),
    ]));
    expect((initial.body.transactionSupport as { supported: boolean }).supported).toBe(true);
    expect(initial.body.owners).toMatchObject({ activeCount: 0, archivedCount: 0 });
    expect(await snapshot(database)).toEqual(beforePlan);

    const password = randomPassword();
    const identity = {
      username: "disposable-owner",
      displayName: "Disposable Owner",
      email: "disposable-owner@example.test",
    };
    const weak = await execute(cookies, {
      ...identity,
      password: "short",
      confirmPassword: "short",
      planDigest: initial.body.planDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(weak.status).toBe(400);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(0);

    const duplicate = await execute(cookies, {
      ...identity,
      username: "taken-user",
      password,
      confirmPassword: password,
      planDigest: initial.body.planDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(duplicate.status).toBe(409);
    expect(await database.collection("bootstrapRuns").countDocuments({})).toBe(0);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(0);

    const created = await execute(cookies, {
      ...identity,
      password,
      confirmPassword: password,
      planDigest: initial.body.planDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(created.status, describeResult(created)).toBe(200);
    expect(created.body.status).toBe("completed");
    expect(created.body.owner).toMatchObject({ username: identity.username, mustChangePassword: true });
    expect(created.text).not.toContain(password);

    const owner = await database.collection("staffAccounts").findOne({ rank: "owner" });
    expect(owner).toBeTruthy();
    expect(owner!.mustChangePassword).toBe(true);
    expect(await verifyPassword(password, owner!.passwordHash)).toBe(true);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner", archivedAt: null })).toBe(1);
    expect(await database.collection<Document & { _id: string }>("test").findOne({ _id: "preserved-fixture" })).toMatchObject({ value: 42 });
    expect(await database.collection("test").indexExists("preserved_idx")).toBe(true);
    expect(await database.collection<Document & { _id: string }>("loginEvents").findOne({ _id: "preserved-login-fixture" })).toMatchObject({
      identifier: "synthetic@example.test",
      success: false,
    });
    expect(await database.collection("staffAccounts").indexExists("username_uq")).toBe(true);
    const createdRun = created.body.run as { id: string; status: string };
    const run = await database.collection<Document & { _id: string }>("bootstrapRuns").findOne({ _id: createdRun.id });
    expect(run).toMatchObject({ status: "completed", passwordHash: null });
    expect(JSON.stringify(run)).not.toContain(password);

    // A lost response can be retried without creating a second Owner.
    const retried = await execute(cookies, {
      runId: createdRun.id,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(retried.status, describeResult(retried)).toBe(200);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(1);

    const completedPlan = await plan(cookies);
    expect(completedPlan.status).toBe(200);
    expect((completedPlan.body.owners as { activeCount: number }).activeCount).toBe(1);
    expect(completedPlan.body.run).toMatchObject({ status: "completed" });
    expect(completedPlan.text).not.toContain("passwordHash");

    // The created identity must use the ordinary login and password-change
    // flow, not a bootstrap-only authentication path.
    const firstLogin = await loginAs(identity.username, password, { origin: API });
    expect(firstLogin.status).toBe(200);
    expect(firstLogin.body.mustChangePassword).toBe(true);
    const afterFirstLogin = await plan(cookies);
    expect(afterFirstLogin.status, describeResult(afterFirstLogin)).toBe(200);
    expect(afterFirstLogin.body.planDigest).toBe(completedPlan.body.planDigest);
    expect(afterFirstLogin.body.owners).toMatchObject({
      accounts: [expect.objectContaining({ username: identity.username, mustChangePassword: true })],
    });
    const nextPassword = randomPassword();
    const { POST: changePassword } = await import("@/app/api/auth/password/route");
    const changed = await call(changePassword, "POST", "/api/auth/password", {
      origin: API,
      cookies: firstLogin.cookies,
      csrf: firstLogin.csrf,
      body: { current: password, next: nextPassword },
    });
    expect(changed.status, describeResult(changed)).toBe(200);
    const oldPasswordLogin = await loginAs(identity.username, password, { origin: API });
    expect(oldPasswordLogin.status).toBe(401);
    const newPasswordLogin = await loginAs(identity.username, nextPassword, { origin: API });
    expect(newPasswordLogin.status).toBe(200);
    expect(newPasswordLogin.body.mustChangePassword).toBe(false);
    expect(await database.collection<Document & { _id: string }>("loginEvents").findOne({ _id: "preserved-login-fixture" })).toBeTruthy();
    const afterPasswordChange = await plan(cookies);
    expect(afterPasswordChange.status, describeResult(afterPasswordChange)).toBe(200);
    expect(afterPasswordChange.body.planDigest).not.toBe(completedPlan.body.planDigest);
    expect(afterPasswordChange.body.owners).toMatchObject({
      accounts: [expect.objectContaining({ username: identity.username, mustChangePassword: false })],
    });

    // Add an archived synthetic Owner while the catalog index is still in its
    // expected non-unique rank form. It must remain visible and blocking.
    await database.collection<Document & { _id: string }>("staffAccounts").insertOne({
      _id: "archived-owner-fixture",
      username: "archived-owner-fixture",
      staffCode: "PH-9999",
      rank: "owner",
      status: "disabled",
      archivedAt: new Date(),
    });

    // Add only disposable fixtures, then prove reconciliation is still read-only.
    await database.collection<Document & { _id: string }>("unexpected_fixture").insertOne({ _id: "fixture", value: 1 });
    await database.collection("staffAccounts").dropIndex("rank_idx");
    await database.collection("staffAccounts").createIndex(
      { rank: 1 },
      {
        name: "rank_idx",
        unique: true,
        partialFilterExpression: { rank: "owner", archivedAt: null },
      },
    );
    const beforeDriftPlan = await snapshot(database);
    const drift = await plan(cookies);
    expect(drift.status, describeResult(drift)).toBe(200);
    expect(drift.body.blockingReasons).toEqual(expect.arrayContaining([
      "active_owner_exists",
      "owner_accounts_present",
      "unexpected_collections",
      "unexpected_data",
      "conflicting_indexes",
    ]));
    expect(drift.body.unexpectedCollections).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "unexpected_fixture", documentCount: 1 }),
    ]));
    expect(await snapshot(database)).toEqual(beforeDriftPlan);

    // Owner history is inventory, not permission to replace or resurrect an
    // identity. Mark the disposable active record inactive for the state check.
    await database.collection("staffAccounts").updateOne(
      { rank: "owner", archivedAt: null },
      { $set: { status: "disabled" } },
    );
    const ownerState = await plan(cookies);
    expect(ownerState.status, describeResult(ownerState)).toBe(200);
    expect(ownerState.body.owners).toMatchObject({
      totalCount: 2,
      activeStatusCount: 0,
      inactiveCount: 1,
      archivedCount: 1,
    });
    expect(ownerState.body.blockingReasons).toContain("owner_accounts_present");
  });
});
