/**
 * Guard-rail tests for the TEST-ONLY database scripts (scripts/seed-test-data.mjs
 * and scripts/inspect-test-db.mjs).
 *
 * These tests intentionally NEVER connect to a database: every case either
 * exercises a refusal path or a dry run, all of which must complete BEFORE any
 * network I/O. They prove the scripts cannot fall back to MONGODB_URI, cannot
 * seed/inspect a non-test database, cannot run in production, and never echo
 * credentials.
 */
import { execFileSync } from "node:child_process";
import path from "path";
import { describe, expect, it } from "vitest";

const REPO = path.resolve(__dirname, "..");
const SEED = path.join(REPO, "scripts", "seed-test-data.mjs");
const INSPECT = path.join(REPO, "scripts", "inspect-test-db.mjs");

const SENTINEL_SECRET = "SUPER-SECRET-PASSWORD-SHOULD-NEVER-PRINT";

type Run = { status: number; out: string };

function run(script: string, env: Record<string, string>): Run {
  try {
    const out = execFileSync(process.execPath, [script], {
      cwd: REPO,
      env: { NODE_ENV: process.env.NODE_ENV ?? "test", PATH: process.env.PATH ?? "", ...env },
      encoding: "utf8",
      timeout: 15_000,
    });
    return { status: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

function expectRefusal(script: string, env: Record<string, string>, message: RegExp) {
  const { status, out } = run(script, env);
  expect(status).not.toBe(0);
  expect(out).toMatch(message);
  // Credentials must never appear in any output, success or failure.
  expect(out).not.toContain(SENTINEL_SECRET);
}

describe("seed-test-data.mjs safety rails", () => {
  it("refuses to run without TEST_MONGODB_URI and never falls back to MONGODB_URI", () => {
    expectRefusal(
      SEED,
      { MONGODB_URI: `mongodb+srv://user:${SENTINEL_SECRET}@prod-cluster.example/pridehaven` },
      /TEST_MONGODB_URI is required|NEVER uses it/,
    );
  });

  it("refuses a URI whose database name does not contain 'test'", () => {
    expectRefusal(
      SEED,
      { TEST_MONGODB_URI: `mongodb+srv://user:${SENTINEL_SECRET}@cluster.example/pridehaven` },
      /does not contain "test"/,
    );
  });

  it("refuses a URI with no database name in the path", () => {
    expectRefusal(
      SEED,
      { TEST_MONGODB_URI: `mongodb+srv://user:${SENTINEL_SECRET}@cluster.example/` },
      /does not contain "test"/,
    );
  });

  it("refuses a well-known production database name even with TEST_MONGODB_URI set", () => {
    expectRefusal(
      SEED,
      { TEST_MONGODB_URI: `mongodb+srv://user:${SENTINEL_SECRET}@cluster.example/pridehaven_prod` },
      /does not contain "test"/,
    );
  });

  it("refuses malformed connection strings", () => {
    expectRefusal(
      SEED,
      { TEST_MONGODB_URI: `not-a-connection-string/pridehaven_test` },
      /malformed/,
    );
  });

  it("refuses when NODE_ENV=production even with a valid test URI", () => {
    expectRefusal(
      SEED,
      {
        NODE_ENV: "production",
        TEST_MONGODB_URI: `mongodb+srv://user:${SENTINEL_SECRET}@cluster.example/pridehaven_test`,
      },
      /NODE_ENV=production/,
    );
  });

  it("accepts a valid pridehaven_test URI in dry-run mode without connecting", () => {
    const { status, out } = run(SEED, {
      TEST_MONGODB_URI: `mongodb+srv://user:${SENTINEL_SECRET}@cluster.example/pridehaven_test`,
      SEED_DRY_RUN: "1",
    });
    expect(status).toBe(0);
    expect(out).toMatch(/DRY RUN/);
    expect(out).toContain("pridehaven_test");
    // Password masking: the secret must never be echoed back.
    expect(out).not.toContain(SENTINEL_SECRET);
  });

  it("honours TEST_MONGODB_DB override only when the name still contains 'test'", () => {
    const bad = run(SEED, {
      TEST_MONGODB_URI: `mongodb+srv://user:${SENTINEL_SECRET}@cluster.example/`,
      TEST_MONGODB_DB: "pridehaven",
      SEED_DRY_RUN: "1",
    });
    expect(bad.status).not.toBe(0);
    expect(bad.out).toMatch(/does not contain "test"/);
    expect(bad.out).not.toContain(SENTINEL_SECRET);

    const good = run(SEED, {
      TEST_MONGODB_URI: `mongodb+srv://user:${SENTINEL_SECRET}@cluster.example/`,
      TEST_MONGODB_DB: "pridehaven-test-override",
      SEED_DRY_RUN: "1",
    });
    expect(good.status).toBe(0);
    expect(good.out).toContain("pridehaven-test-override");
    expect(good.out).not.toContain(SENTINEL_SECRET);
  });
});

describe("inspect-test-db.mjs safety rails", () => {
  it("refuses to run without TEST_MONGODB_URI and never falls back to MONGODB_URI", () => {
    expectRefusal(
      INSPECT,
      { MONGODB_URI: `mongodb+srv://user:${SENTINEL_SECRET}@prod-cluster.example/pridehaven` },
      /TEST_MONGODB_URI is required|NEVER uses it/,
    );
  });

  it("refuses a URI whose database name does not contain 'test'", () => {
    expectRefusal(
      INSPECT,
      { TEST_MONGODB_URI: `mongodb+srv://user:${SENTINEL_SECRET}@cluster.example/pridehaven` },
      /does not contain "test"/,
    );
  });

  it("refuses when NODE_ENV=production even with a valid test URI", () => {
    expectRefusal(
      INSPECT,
      {
        NODE_ENV: "production",
        TEST_MONGODB_URI: `mongodb+srv://user:${SENTINEL_SECRET}@cluster.example/pridehaven_test`,
      },
      /NODE_ENV=production/,
    );
  });
});
