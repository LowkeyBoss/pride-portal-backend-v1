/** Disposable recovery test: resume a prepared run without a plaintext password. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import type { Db, Document } from "mongodb";
import { getMongoClient } from "@/db/mongo";
import { getCatalogDigest } from "@/db/initialization";
import { bootstrapRunId } from "@/lib/bootstrap-execution";
import { getBootstrapTarget } from "@/lib/bootstrap-target";
import { generateTotp } from "@/lib/bootstrap-mfa";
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
    const resumed = await execute(cookies, {
      runId,
      planDigest: refreshed.body.planDigest,
      mfaCode: generateTotp(TEST_SECRET),
    });
    expect(resumed.status, describeResult(resumed)).toBe(200);
    expect(resumed.body.status).toBe("completed");
    expect(resumed.text).not.toContain(password);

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
