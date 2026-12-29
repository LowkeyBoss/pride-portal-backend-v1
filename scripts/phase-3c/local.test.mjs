import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { fresh, guard } from "./local.mjs";

test("example has no active seed credentials or signing key", () => {
  const lines = fs
    .readFileSync(new URL("../../.env.example", import.meta.url), "utf8")
    .split(/\r?\n/);
  const entries = (key) =>
    lines.map((s) => s.trim()).filter((s) => s.startsWith(`${key}=`));
  // Boolean assertions avoid echoing a future regression's credential in TAP.
  assert.ok(entries("SEED_OWNER_PASSWORD").length === 0);
  assert.ok(
    entries("AUTH_SECRET").length === 1 &&
      entries("AUTH_SECRET")[0] === "AUTH_SECRET=",
  );
  assert.ok(
    entries("MONGODB_URI").length === 1 &&
      entries("MONGODB_URI")[0] ===
        "MONGODB_URI=mongodb://127.0.0.1:27017/pride_haven_local?replicaSet=rs0",
  );
});

test("launcher rejects inherited service configuration before startup", () => {
  for (const key of [
    "AUTH_SECRET",
    "MONGODB_URI",
    "SEED_OWNER_PASSWORD",
    "TEST_DATABASE_URL",
    "COOKIE_DOMAIN",
    "CORS_ORIGINS",
  ]) {
    assert.throws(() => guard({ [key]: "synthetic" }), /Refusing inherited/);
  }
});

test("run secrets are generated independently", () => {
  const generated = Array.from({ length: 64 }, fresh);
  assert.ok(generated.every((s) => s.length >= 43));
  assert.equal(new Set(generated).size, generated.length);
});

test("workflows cannot select hosted credentials, expose summaries, or publish artifacts", () => {
  const directory = new URL("../../.github/workflows/", import.meta.url);
  for (const name of fs
    .readdirSync(directory)
    .filter((n) => /\.ya?ml$/.test(n))) {
    const text = fs.readFileSync(new URL(name, directory), "utf8");
    for (const forbidden of [
      /\bsecrets\s*[.[]/i,
      /GITHUB_STEP_SUMMARY/i,
      /upload-artifact|git push|contents:\s*write|pull_request_target/i,
      /mongodb\+srv:|\.vercel\.app/i,
      /echo[^\n]*\$(?:OWNER|STAFF)_PASSWORD/i,
    ]) {
      assert.ok(
        !forbidden.test(text),
        `${name} violates local-only workflow policy`,
      );
    }
    for (const match of text.matchAll(/mongodb:\/\/([^/:\s]+)/g))
      assert.ok(match[1] === "127.0.0.1");
  }
});

test("legacy dispatches delegate exclusively to secret-free local CI", () => {
  const read = (name) =>
    fs.readFileSync(
      new URL(`../../.github/workflows/${name}.yml`, import.meta.url),
      "utf8",
    );
  for (const name of ["arena-verify", "live-verify"]) {
    const lines = read(name).trim().split("\n");
    assert.deepEqual(lines.slice(1), [
      "on: workflow_dispatch",
      "permissions:",
      "  contents: read",
      "jobs:",
      "  verify:",
      "    uses: ./.github/workflows/ci.yml",
    ]);
  }
  const ci = read("ci");
  assert.ok(ci.includes("::add-mask::$value"));
  assert.ok(ci.includes("persist-credentials: false"));
  assert.ok(
    [...ci.matchAll(/REPORT_(?:JSON|MD):\s*(\S+)/g)].every(
      (m) => m[1] === "/dev/null",
    ),
  );
});

for (const name of ["seed-test-data", "inspect-test-db"])
  test(`${name} refuses a hosted test URI before connecting`, () => {
    const path = fileURLToPath(new URL(`../${name}.mjs`, import.meta.url));
    const r = spawnSync(process.execPath, [path], {
      env: {
        PATH: process.env.PATH,
        TEST_MONGODB_URI: "mongodb://fixture.invalid/pridehaven_test",
      },
      encoding: "utf8",
      timeout: 4000,
    });
    assert.ok(r.status !== 0);
    assert.ok(
      r.stderr.includes(
        "Only a disposable loopback MongoDB instance is permitted",
      ),
    );
  });

test("legacy verification tooling accepts credential-free loopback origins only", async () => {
  const { localTestOrigin } = await import("../local-test-origin.mjs");
  assert.equal(
    localTestOrigin("http://127.0.0.1:3000/"),
    "http://127.0.0.1:3000",
  );
  for (const v of [
    "not a URL",
    "https://host.invalid",
    "http://localhost.example.invalid",
    "http://127.0.0.1/?test=fixture",
    "http://fixture@127.0.0.1",
    "http://127.0.0.1/api",
    "ftp://127.0.0.1",
  ])
    assert.throws(() => localTestOrigin(v));
});
