/** Disposable recovery test: resume a prepared run without a plaintext password. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import type { Db, Document } from "mongodb";
import { getMongoClient } from "@/db/mongo";
import { getCatalogDigest } from "@/db/initialization";
import { bootstrapRunId } from "@/lib/bootstrap-execution";
import { getBootstrapTarget } from "@/lib/bootstrap-target";
import { generateTotp, verifyTotp } from "@/lib/bootstrap-mfa";
import { hashPassword, verifyPassword } from "@/lib/password-hasher.js";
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
  ENV.BOOTSTRAP_APPROVAL_REFERENCE = "disposable-recovery-test";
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

async function execute(cookies: Cookies, body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/bootstrap/execute/route");
  return call(POST, "POST", "/api/bootstrap/execute", {
    origin: API,
    cookies,
    headers: { "X-Requested-With": "XMLHttpRequest" },
    body,
  });
}

describe.runIf(mongoReady)("durable bootstrap recovery", () => {
  it("resumes a prepared run with MFA and no password in the request", async () => {
    const database = await rawDb();
    const cookies = await unlock();
    const initial = await plan(cookies);
    expect(initial.status, describeResult(initial)).toBe(200);

    const target = getBootstrapTarget("execution");
    const catalogDigest = getCatalogDigest();
    const runId = bootstrapRunId(target, catalogDigest);
    const password = randomPassword();
    const passwordHash = await hashPassword(password);
    const identity = {
      username: "recovery-owner",
      displayName: "Recovery Owner",
      email: "recovery-owner@example.test",
    };
    const identityDigest = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
    const now = new Date();
    await database.collection<Document & { _id: string }>("bootstrapRuns").insertOne({
      _id: runId,
      version: 1,
      targetFingerprint: target.fingerprint,
      catalogDigest,
      planDigest: initial.body.planDigest,
      status: "prepared",
      identityDigest,
      ...identity,
      ownerId: "staff_recovery_test",
      staffCode: null,
      passwordHash,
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

    const refreshed = await plan(cookies);
    expect(refreshed.status, describeResult(refreshed)).toBe(200);
    expect(refreshed.body.run).toMatchObject({ id: runId, status: "prepared" });

    // Simulate an interruption after only part of the catalog was created.
    // The original digest remains bound to the run; the refreshed digest must
    // describe this new, still-safe partial state.
    await database.createCollection("staffAccounts");
    await database.collection("staffAccounts").createIndex(
      { username: 1 },
      { name: "username_uq", unique: true },
    );
    const partial = await plan(cookies);
    expect(partial.status, describeResult(partial)).toBe(200);
    expect(partial.body.planDigest).not.toBe(initial.body.planDigest);
    expect(partial.body.blockingReasons).toEqual([]);

    const missingDigests = await execute(cookies, {
      runId,
      planDigest: partial.body.planDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(missingDigests.status).toBe(400);
    const wrongOriginal = await execute(cookies, {
      runId,
      planDigest: partial.body.planDigest,
      originalPlanDigest: "0".repeat(64),
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(wrongOriginal.status).toBe(409);

    // A second non-blocking schema/data change makes the previous current
    // digest stale. It must not silently authorize the interrupted run.
    await database.createCollection("documents");
    await database.collection<Document & { _id: string }>("documents").insertOne({ _id: "interrupted-document", slug: "interrupted" });
    const changed = await plan(cookies);
    expect(changed.status, describeResult(changed)).toBe(200);
    const stalePlanAttempt = await execute(cookies, {
      runId,
      planDigest: partial.body.planDigest,
      originalPlanDigest: initial.body.planDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(stalePlanAttempt.status).toBe(409);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(0);

    // Simulate a worker that died after claiming its lease. An expired lease
    // may be claimed, but a replayed MFA step may not.
    const runs = database.collection<Document & { _id: string }>("bootstrapRuns");
    await runs.updateOne(
      { _id: runId },
      { $set: { status: "running", leaseHash: "expired-test-lease", leaseExpiresAt: new Date(Date.now() - 1_000) } },
    );
    const replayCode = generateTotp(TEST_SECRET);
    const replayStep = verifyTotp(TEST_SECRET, replayCode).step;
    expect(replayStep).not.toBeNull();
    await runs.updateOne({ _id: runId }, { $set: { mfaStep: replayStep } });
    const replay = await execute(cookies, {
      runId,
      planDigest: changed.body.planDigest,
      originalPlanDigest: initial.body.planDigest,
      mfaCode: replayCode,
    });
    expect(replay.status).toBe(409);
    await runs.updateOne({ _id: runId }, { $set: { mfaStep: null } });

    const latest = await plan(cookies);
    expect(latest.status, describeResult(latest)).toBe(200);
    const resumed = await execute(cookies, {
      runId,
      planDigest: latest.body.planDigest,
      originalPlanDigest: initial.body.planDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(resumed.status, describeResult(resumed)).toBe(200);
    expect(resumed.body.status).toBe("completed");
    expect(resumed.text).not.toContain(password);
    expect(await database.collection<Document & { _id: string }>("documents").findOne({ _id: "interrupted-document" })).toMatchObject({ slug: "interrupted" });

    const owner = await database.collection("staffAccounts").findOne({ username: identity.username });
    expect(owner).toBeTruthy();
    expect(await verifyPassword(password, owner!.passwordHash)).toBe(true);
    const run = await database.collection<Document & { _id: string }>("bootstrapRuns").findOne({ _id: runId });
    expect(run).toMatchObject({ status: "completed", passwordHash: null });
    expect(JSON.stringify(run)).not.toContain(password);

    // A completed response is idempotent only while the same active Owner is
    // still present. Never report success for a deleted or replaced identity.
    await database.collection("staffAccounts").deleteOne({ _id: owner!._id });
    const stale = await execute(cookies, {
      runId,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(stale.status).toBe(409);
    expect(stale.text).not.toContain(password);
  });
});
