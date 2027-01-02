/** Disposable interrupted-recovery and transaction-failure coverage. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Db, Document, MongoClient } from "mongodb";
import { getMongoClient } from "@/db/mongo";
import { getCatalogDigest } from "@/db/initialization";
import {
  bootstrapInitializationId,
  bootstrapRunId,
} from "@/lib/bootstrap-execution";
import { getBootstrapTarget } from "@/lib/bootstrap-target";
import { generateTotp, verifyTotp } from "@/lib/bootstrap-mfa";
import { verifyPassword } from "@/lib/password-hasher.js";
import {
  API,
  call,
  describeResult,
  parseSetCookies,
  randomPassword,
  startTestDatabase,
  type Cookies,
} from "@/test-harness";

const db = await startTestDatabase({ requireTransactions: true, requireLoopback: true });
const mongoReady = db.ready;
if (process.env.CI && !mongoReady) {
  throw new Error("Bootstrap recovery tests require a disposable loopback replica set in CI.");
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
  ENV.BOOTSTRAP_APPROVAL_REFERENCE = "disposable-staged-recovery-test";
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

describe.runIf(mongoReady)("staged bootstrap recovery", () => {
  it("recovers partial schema and a failed Owner transaction without losing safeguards", async () => {
    const database = await rawDb();
    await database.createCollection("test");
    await database.collection<Document & { _id: string }>("test").insertOne({ _id: "recovery-test-fixture", value: 7 });
    await database.collection("test").createIndex({ value: 1 }, { name: "recovery_preserved_idx" });
    const cookies = await unlock();
    const initial = await plan(cookies);
    expect(initial.status, describeResult(initial)).toBe(200);

    const target = getBootstrapTarget("execution");
    const catalogDigest = getCatalogDigest();
    const initializationId = bootstrapInitializationId(target, catalogDigest);
    const now = new Date();
    await database.collection<Document & { _id: string }>("bootstrapInitializations").insertOne({
      _id: initializationId,
      version: 1,
      targetFingerprint: target.fingerprint,
      catalogDigest,
      originalPlanDigest: initial.body.planDigest,
      status: "prepared",
      verifiedSchemaDigest: null,
      verifiedPlanDigest: null,
      mfaStep: null,
      mfaVerifiedAt: null,
      leaseHash: null,
      leaseExpiresAt: null,
      createdAt: now,
      updatedAt: now,
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      completedAt: null,
      failedAt: null,
    });

    // Simulate a worker that died after creating only part of the catalog.
    await database.createCollection("staffAccounts");
    await database.collection("staffAccounts").createIndex(
      { username: 1 }, { name: "username_uq", unique: true },
    );
    await database.collection<Document & { _id: string }>("staffAccounts").insertOne({
      _id: "recovery-staff-fixture",
      username: "recovery-taken-user",
      staffCode: "PH-0001",
      rank: "junior_mod",
      status: "active",
      archivedAt: null,
      passwordHash: "synthetic-fixture",
    });
    const partial = await plan(cookies);
    expect(partial.status, describeResult(partial)).toBe(200);
    expect(partial.body.planDigest).not.toBe(initial.body.planDigest);
    expect(partial.body.blockingReasons).toEqual([]);
    expect(partial.body.initialization).toMatchObject({ id: initializationId, status: "prepared" });

    const recoveryBinding = {
      runId: initializationId,
      originalPlanDigest: initial.body.planDigest,
      catalogDigest,
    };
    const missingOriginal = await initialize(cookies, {
      runId: initializationId,
      planDigest: partial.body.planDigest,
      schemaDigest: partial.body.schemaDigest,
      catalogDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(missingOriginal.status).toBe(400);
    const wrongOriginal = await initialize(cookies, {
      ...recoveryBinding,
      originalPlanDigest: "0".repeat(64),
      planDigest: partial.body.planDigest,
      schemaDigest: partial.body.schemaDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(wrongOriginal.status).toBe(409);

    // A new reviewed data change makes the previous current digest stale.
    await database.createCollection("documents");
    await database.collection<Document & { _id: string }>("documents").insertOne({
      _id: "interrupted-document", slug: "interrupted",
    });
    const changed = await plan(cookies);
    expect(changed.status, describeResult(changed)).toBe(200);
    const stale = await initialize(cookies, {
      ...recoveryBinding,
      planDigest: partial.body.planDigest,
      schemaDigest: partial.body.schemaDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(stale.status).toBe(409);
    expect(await database.collection<Document & { _id: string }>("bootstrapInitializations").findOne({ _id: initializationId })).toMatchObject({ status: "prepared" });

    // An expired lease can be reclaimed, but a reused authenticator step cannot.
    const replayCode = generateTotp(TEST_SECRET);
    const replayStep = verifyTotp(TEST_SECRET, replayCode).step;
    expect(replayStep).not.toBeNull();
    const initializations = database.collection<Document & { _id: string }>("bootstrapInitializations");
    await initializations.updateOne(
      { _id: initializationId },
      { $set: {
        status: "running",
        leaseHash: "expired-test-lease",
        leaseExpiresAt: new Date(Date.now() - 1_000),
        mfaStep: replayStep,
      } },
    );
    const replay = await initialize(cookies, {
      ...recoveryBinding,
      planDigest: changed.body.planDigest,
      schemaDigest: changed.body.schemaDigest,
      mfaCode: replayCode,
    });
    expect(replay.status).toBe(409);
    await initializations.updateOne({ _id: initializationId }, { $set: { mfaStep: null } });

    const resumedInitialization = await initialize(cookies, {
      ...recoveryBinding,
      planDigest: changed.body.planDigest,
      schemaDigest: changed.body.schemaDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(resumedInitialization.status, describeResult(resumedInitialization)).toBe(200);
    expect(resumedInitialization.body.status).toBe("completed");
    expect(await database.collection<Document & { _id: string }>("test").findOne({ _id: "recovery-test-fixture" })).toMatchObject({ value: 7 });
    expect(await database.collection("test").indexExists("recovery_preserved_idx")).toBe(true);
    expect(await database.collection<Document & { _id: string }>("staffAccounts").findOne({ _id: "recovery-staff-fixture" })).toMatchObject({ username: "recovery-taken-user" });
    expect(await database.collection<Document & { _id: string }>("documents").findOne({ _id: "interrupted-document" })).toMatchObject({ slug: "interrupted" });

    const verified = await plan(cookies);
    expect(verified.status, describeResult(verified)).toBe(200);
    expect(verified.body.initialization).toMatchObject({ status: "completed" });
    const identity = {
      username: "recovery-owner",
      displayName: "Recovery Owner",
      email: "recovery-owner@example.test",
    };
    const password = randomPassword();
    const ownerBody = {
      ...identity,
      password,
      confirmPassword: password,
      initializationId,
      schemaDigest: resumedInitialization.body.schemaDigest,
      catalogDigest,
      planDigest: verified.body.planDigest,
      mfaCode: generateTotp(TEST_SECRET),
    };

    // Force the real transaction boundary to fail once. The route must return
    // a safe error, release its lease, and leave no Owner behind.
    const mongo = await import("@/db/mongo");
    const actualGetMongoClient = mongo.getMongoClient;
    await actualGetMongoClient();
    let transactionAttempts = 0;
    vi.spyOn(mongo, "getMongoClient").mockImplementation(async () => {
      const client = await actualGetMongoClient();
      return new Proxy(client, {
        get(target, property) {
          if (property === "startSession") {
            return () => ({
              withTransaction: async () => {
                transactionAttempts += 1;
                throw new Error("synthetic transaction failure");
              },
              endSession: async () => undefined,
            });
          }
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as MongoClient;
    });
    let failed: Awaited<ReturnType<typeof execute>>;
    try {
      failed = await execute(cookies, ownerBody);
    } finally {
      vi.restoreAllMocks();
    }
    expect(transactionAttempts).toBe(1);
    expect(failed.status, describeResult(failed)).toBe(503);
    expect(failed.text).not.toContain(password);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(0);
    const runs = database.collection<Document & { _id: string }>("bootstrapRuns");
    const runId = bootstrapRunId(target, catalogDigest);
    const failedRun = await runs.findOne({ _id: runId });
    expect(failedRun).toMatchObject({ status: "failed", initializationId });
    expect(failedRun!.passwordHash).toBeTruthy();

    const latest = await plan(cookies);
    expect(latest.status, describeResult(latest)).toBe(200);
    expect(latest.body.run).toMatchObject({ id: runId, status: "failed" });
    const resumeBinding = {
      runId,
      originalPlanDigest: failedRun!.planDigest,
      planDigest: latest.body.planDigest,
      schemaDigest: resumedInitialization.body.schemaDigest,
      initializationId,
      catalogDigest,
    };

    // Owner runs have the same replay and expired-lease recovery rules.
    const ownerReplayCode = generateTotp(TEST_SECRET);
    const ownerReplayStep = verifyTotp(TEST_SECRET, ownerReplayCode).step;
    await runs.updateOne(
      { _id: runId },
      { $set: {
        status: "running",
        leaseHash: "expired-owner-lease",
        leaseExpiresAt: new Date(Date.now() - 1_000),
        mfaStep: ownerReplayStep,
      } },
    );
    const ownerReplay = await execute(cookies, { ...resumeBinding, mfaCode: ownerReplayCode });
    expect(ownerReplay.status).toBe(409);
    await runs.updateOne({ _id: runId }, { $set: { mfaStep: null } });

    // No identity or plaintext password is needed to resume the durable run.
    const resumedOwner = await execute(cookies, {
      ...resumeBinding,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(resumedOwner.status, describeResult(resumedOwner)).toBe(200);
    expect(resumedOwner.body.status).toBe("completed");
    expect(resumedOwner.text).not.toContain(password);
    const owner = await database.collection("staffAccounts").findOne({ username: identity.username });
    expect(owner).toBeTruthy();
    expect(await verifyPassword(password, owner!.passwordHash)).toBe(true);
    expect(owner!.mustChangePassword).toBe(true);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(1);
    expect(await database.collection("staffAccounts").countDocuments({})).toBe(2);
    expect(await runs.findOne({ _id: runId })).toMatchObject({ status: "completed", passwordHash: null });

    // A deleted/replaced identity cannot be reported as a successful retry.
    await database.collection("staffAccounts").deleteOne({ _id: owner!._id });
    const staleCompleted = await execute(cookies, {
      runId,
      catalogDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(staleCompleted.status).toBe(409);
    expect(staleCompleted.text).not.toContain(password);
  });
});
