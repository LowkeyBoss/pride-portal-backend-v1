/**
 * Standalone MongoDB safety coverage. CI runs this file once against a
 * disposable standalone container; the normal replica-set suite skips it.
 * No Production URI or identity is used.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db, Document } from "mongodb";
import { getMongoClient, getTransactionSupport } from "@/db/mongo";
import { createBootstrapAccessToken } from "@/lib/bootstrap-mfa";
import { generateTotp } from "@/lib/bootstrap-mfa";
import { getBootstrapTarget } from "@/lib/bootstrap-target";
import {
  API,
  call,
  describeResult,
  randomPassword,
  startTestDatabase,
  type Cookies,
} from "@/test-harness";

const db = await startTestDatabase({ requireTransactions: false, requireLoopback: true });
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
const TEST_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

async function rawDb(): Promise<Db> {
  return (await getMongoClient()).db(ENV.MONGODB_DB!);
}

let support: { supported: boolean; status: string } = { supported: false, status: "unavailable" };
if (db.ready) {
  try {
    support = await getTransactionSupport(await rawDb());
  } catch {
    // The explicit CI requirement below turns an unavailable target into a
    // failure instead of a misleading skip.
  }
}
const standalone = support.status === "standalone";
if (process.env.REQUIRE_STANDALONE_TEST === "true" && (!db.ready || !standalone)) {
  throw new Error("The dedicated standalone test requires a reachable standalone loopback MongoDB.");
}
if (process.env.CI && !db.ready) {
  throw new Error("The standalone safety suite could not prepare its disposable database.");
}

beforeAll(() => {
  ENV.BOOTSTRAP_ENABLED = "true";
  ENV.BOOTSTRAP_EXECUTION_ENABLED = "true";
  ENV.BOOTSTRAP_APPROVAL_REFERENCE = "disposable-standalone-test";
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

function accessCookie(): Cookies {
  const target = getBootstrapTarget("planning");
  return { ph_bootstrap_access: createBootstrapAccessToken(target.fingerprint).token };
}

async function plan(cookies: Cookies) {
  const { GET } = await import("@/app/api/bootstrap/plan/route");
  return call(GET, "GET", "/api/bootstrap/plan", {
    origin: API,
    cookies,
    headers: { "X-Requested-With": "XMLHttpRequest" },
  });
}

describe.runIf(db.ready && standalone)("standalone transaction refusal", () => {
  it("inventories read-only and refuses writes before creating any collection", async () => {
    const database = await rawDb();
    const cookies = accessCookie();
    const before = await snapshot(database);
    expect(before).toEqual({});

    const initial = await plan(cookies);
    expect(initial.status, describeResult(initial)).toBe(200);
    expect(initial.body.readOnly).toBe(true);
    expect(initial.body.canInitialize).toBe(false);
    expect(initial.body.transactionSupport).toMatchObject({ supported: false, status: "standalone" });
    expect(initial.body.blockingReasons).toContain("transactions_unsupported");
    expect(await snapshot(database)).toEqual(before);

    const { POST: access } = await import("@/app/api/bootstrap/access/route");
    const accessResult = await call(access, "POST", "/api/bootstrap/access", {
      origin: API,
      headers: { "X-Requested-With": "XMLHttpRequest" },
      body: { mfaCode: generateTotp(TEST_SECRET) },
    });
    expect(accessResult.status).toBe(503);
    expect(await snapshot(database)).toEqual(before);

    const { POST: initialize } = await import("@/app/api/bootstrap/initialize/route");
    const initializeResult = await call(initialize, "POST", "/api/bootstrap/initialize", {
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
    expect(initializeResult.status).toBe(503);
    expect(initializeResult.text).not.toContain("password");
    expect(await snapshot(database)).toEqual(before);

    const identity = {
      username: "standalone-owner",
      displayName: "Standalone Owner",
      email: "standalone-owner@example.test",
    };
    const password = randomPassword();
    const { POST: execute } = await import("@/app/api/bootstrap/execute/route");
    const executeResult = await call(execute, "POST", "/api/bootstrap/execute", {
      origin: API,
      cookies,
      headers: { "X-Requested-With": "XMLHttpRequest" },
      body: {
        ...identity,
        password,
        confirmPassword: password,
        planDigest: initial.body.planDigest,
        mfaCode: generateTotp(TEST_SECRET),
      },
    });
    expect(executeResult.status).toBe(503);
    expect(executeResult.text).not.toContain(password);
    expect(await snapshot(database)).toEqual(before);
  });
});
