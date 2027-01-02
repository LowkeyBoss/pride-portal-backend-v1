/** Disposable unsafe-inventory and existing-Owner refusal coverage. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db, Document } from "mongodb";
import { getMongoClient } from "@/db/mongo";
import { generateTotp } from "@/lib/bootstrap-mfa";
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
  throw new Error("Bootstrap conflict tests require a disposable loopback replica set in CI.");
}
const TEST_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const ENV = process.env as Record<string, string | undefined>;
const saved = { ...ENV };
const BOOTSTRAP_KEYS = [
  "BOOTSTRAP_ENABLED", "BOOTSTRAP_EXECUTION_ENABLED", "BOOTSTRAP_APPROVAL_REFERENCE",
  "BOOTSTRAP_MFA_SECRET", "BOOTSTRAP_ALLOW_PRODUCTION", "BOOTSTRAP_ALLOW_LOCAL",
] as const;

beforeAll(() => {
  ENV.BOOTSTRAP_ENABLED = "true";
  ENV.BOOTSTRAP_EXECUTION_ENABLED = "true";
  ENV.BOOTSTRAP_APPROVAL_REFERENCE = "disposable-bootstrap-conflict-test";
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

describe.runIf(mongoReady)("unsafe bootstrap inventory", () => {
  it("refuses matching/conflicting/unexpected objects and preserves an existing Owner", async () => {
    const database = await rawDb();
    await database.createCollection("staffAccounts");
    await database.collection("staffAccounts").createIndex(
      { username: 1 }, { name: "username_uq", unique: true },
    );
    await database.collection("staffAccounts").createIndex(
      { rank: 1 },
      {
        name: "rank_idx",
        unique: true,
        partialFilterExpression: { rank: "owner", archivedAt: null },
      },
    );
    await database.collection<Document & { _id: string }>("staffAccounts").insertOne({
      _id: "existing-owner-fixture",
      username: "existing-owner",
      staffCode: "PH-0001",
      rank: "owner",
      status: "active",
      archivedAt: null,
      passwordHash: "synthetic-existing-owner",
    });
    await database.createCollection("test");
    await database.collection<Document & { _id: string }>("test").insertOne({ _id: "conflict-test-fixture", value: 9 });
    await database.collection("test").createIndex({ value: 1 }, { name: "conflict_preserved_idx" });
    await database.collection<Document & { _id: string }>("unexpected_fixture").insertOne({ _id: "unexpected", value: 1 });

    const cookies = await unlock();
    const { GET } = await import("@/app/api/bootstrap/plan/route");
    const initial = await call(GET, "GET", "/api/bootstrap/plan", {
      origin: API,
      cookies,
      headers: { "X-Requested-With": "XMLHttpRequest" },
    });
    expect(initial.status, describeResult(initial)).toBe(200);
    expect(initial.body.canInitialize).toBe(false);
    expect(initial.body.canCreateOwner).toBe(false);
    expect(initial.body.schemaBlockingReasons).toEqual(expect.arrayContaining([
      "conflicting_indexes", "unexpected_collections", "unexpected_data",
    ]));
    expect(initial.body.blockingReasons).toContain("owner_accounts_present");
    expect((initial.body.indexes as { existing: unknown[] }).existing).toEqual(expect.arrayContaining([
      expect.objectContaining({ collection: "staffAccounts", name: "username_uq", kind: "existing" }),
    ]));

    const { POST: initialize } = await import("@/app/api/bootstrap/initialize/route");
    const refused = await call(initialize, "POST", "/api/bootstrap/initialize", {
      origin: API,
      cookies,
      headers: { "X-Requested-With": "XMLHttpRequest" },
      body: {
        planDigest: initial.body.planDigest,
        schemaDigest: initial.body.schemaDigest,
        catalogDigest: initial.body.catalogDigest,
        mfaCode: generateTotp(TEST_SECRET),
      },
    });
    expect(refused.status).toBe(409);
    expect(await database.collection("bootstrapInitializations").countDocuments({})).toBe(0);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(1);
    expect(await database.collection<Document & { _id: string }>("staffAccounts").findOne({ _id: "existing-owner-fixture" })).toMatchObject({ username: "existing-owner" });
    expect(await database.collection<Document & { _id: string }>("unexpected_fixture").findOne({ _id: "unexpected" })).toMatchObject({ value: 1 });
    expect(await database.collection<Document & { _id: string }>("test").findOne({ _id: "conflict-test-fixture" })).toMatchObject({ value: 9 });
    expect(await database.collection("test").indexExists("conflict_preserved_idx")).toBe(true);
    const rankIndex = (await database.collection("staffAccounts").listIndexes().toArray())
      .find((index) => index.name === "rank_idx");
    expect(rankIndex?.unique).toBe(true);

    // Owner creation is independently refused before initialization, even with
    // a syntactically valid identity and the reviewed digests.
    const password = randomPassword();
    const { POST: execute } = await import("@/app/api/bootstrap/execute/route");
    const ownerRefused = await call(execute, "POST", "/api/bootstrap/execute", {
      origin: API,
      cookies,
      headers: { "X-Requested-With": "XMLHttpRequest" },
      body: {
        username: "new-owner",
        displayName: "New Owner",
        email: "new-owner@example.test",
        password,
        confirmPassword: password,
        planDigest: initial.body.planDigest,
        schemaDigest: initial.body.schemaDigest,
        catalogDigest: initial.body.catalogDigest,
        mfaCode: generateTotp(TEST_SECRET),
      },
    });
    expect(ownerRefused.status).toBe(409);
    expect(ownerRefused.text).not.toContain(password);
    expect(await database.collection("staffAccounts").countDocuments({ rank: "owner" })).toBe(1);
  });
});
