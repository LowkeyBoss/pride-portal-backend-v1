// Local reconstruction overlay: replace the two historical hosted probes, never run them.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { preflight } from "./local.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
const f = preflight(process.argv[2], true);
const patch = fileURLToPath(
  new URL("../../handoff/phase-3c/frontend-dashboard.patch", import.meta.url),
);
const baseline = JSON.parse(
  fs.readFileSync(
    new URL("../../handoff/phase-3c/baseline.json", import.meta.url),
  ),
);
assert.equal(
  createHash("sha256").update(fs.readFileSync(patch)).digest("hex"),
  baseline.dashboardPatchDigest,
);
try {
  execFileSync("git", ["apply", "--reverse", "--check", patch], {
    cwd: f,
    stdio: "ignore",
  });
} catch {
  execFileSync("git", ["apply", "--check", "--whitespace=error-all", patch], {
    cwd: f,
  });
  execFileSync("git", ["apply", "--whitespace=error-all", patch], { cwd: f });
}
const directory = path.join(f, ".github/workflows");
assert.equal(fs.realpathSync(directory), directory);
const expected = ["backend-contract-probe.yml", "browser-verification.yml"];
assert.deepEqual(fs.readdirSync(directory).sort(), expected);
for (const name of expected) {
  const file = path.join(directory, name);
  assert(fs.lstatSync(file).isFile());
  fs.writeFileSync(
    file,
    `name: Local-only ${name.split(".")[0]} preflight
on: workflow_dispatch
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci --ignore-scripts
      - run: npm run typecheck
`,
  );
}

// The historical public env template selected demo and a hosted API by default.
const envFile = path.join(f, ".env.example");
assert(fs.lstatSync(envFile).isFile());
fs.copyFileSync(
  new URL("../../docs/phase-3c/frontend.env.example", import.meta.url),
  envFile,
);

// These archived tools are for hosted probing / legacy account seeding. The
// disposable frontend has no reason to accept their credentials or emit captures.
const disabledProbe = '#!/usr/bin/env node\nconsole.error("Unavailable in this disposable checkout: use the backend Phase 3C launcher.");\nprocess.exitCode = 2;\n';
for (const name of ['backend-contract-probe.mjs','browser-verification.mjs','seed.mjs','seed-documents.mjs']) {
  const target = path.join(f,'scripts',name);
  assert.equal(fs.realpathSync(target),target);assert(fs.lstatSync(target).isFile());
  fs.writeFileSync(target,disabledProbe);
}
preflight(f);
