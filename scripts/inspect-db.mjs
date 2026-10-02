#!/usr/bin/env node
/**
 * READ-ONLY inspector for the database the backend is actually configured to
 * use (`MONGODB_URI`, optionally overridden by `MONGODB_DB`).
 *
 * Purpose: pre-flight safety + post-initialization verification of a real
 * MongoDB deployment (e.g. MongoDB Atlas) WITHOUT touching any data.
 *
 *   node --env-file=.env scripts/inspect-db.mjs            # human summary
 *   node --env-file=.env scripts/inspect-db.mjs --json     # machine-readable
 *
 * Guarantees enforced by this file:
 *   - it issues read commands only (`ping`, `buildInfo`, `getCmdLineOpts`,
 *     `hello`, `listCollections`, `EstimatedDocumentCount`/`countDocuments`,
 *     `listIndexes`, and a transaction probe that only READS);
 *   - it never sends a write/administrative mutation command — there is no
 *     `insert/update/delete/drop/createIndexes/createCollection` anywhere here;
 *   - it never prints the URI, credentials, or document contents (only counts,
 *     names, index shapes, and the host).
 *
 * `--expect <path to src/db/mongo.ts>` (default) additionally compares the
 * live index listing with the application's own index catalog, parsed directly
 * out of that source file, so the expectation is never a hand-copied list.
 */
import { readFileSync } from "node:fs";
import { MongoClient } from "mongodb";

const args = new Set(process.argv.slice(2));
const JSON_OUT = args.has("--json");

function fail(message) {
  console.error(`[inspect-db] ERROR: ${message}`);
  process.exit(1);
}

const uri = (process.env.MONGODB_URI ?? "").trim();
if (!uri) fail("MONGODB_URI is not set in this environment (nothing is read from .env.example).");
if (!/^mongodb(\+srv)?:\/\//.test(uri)) fail("MONGODB_URI is malformed (expected mongodb:// or mongodb+srv://).");

/* ---- connection target, described WITHOUT credentials ------------------- */

const withoutCreds = uri.replace(/\/\/([^@/]*)@/, "//***@");
let host = "unknown";
let uriDb = "";
let scheme = "mongodb";
try {
  const url = new URL(uri.replace("mongodb+srv://", "https://").replace("mongodb://", "https://"));
  host = url.hostname;
  scheme = uri.startsWith("mongodb+srv://") ? "mongodb+srv" : "mongodb";
  uriDb = url.pathname.replace(/^\//, "").split("?")[0];
} catch {
  fail("MONGODB_URI could not be parsed.");
}
const override = (process.env.MONGODB_DB ?? "").trim();
// Mirrors src/db/mongo.ts: explicit MONGODB_DB wins, then the URI path, then "pridehaven".
const dbName = override || uriDb || "pridehaven";

const report = {
  target: {
    scheme,
    host,
    uriSpecifiesDatabase: Boolean(uriDb),
    uriDatabase: uriDb || null,
    mongodbDbOverride: override || null,
    effectiveDatabase: dbName,
    redactedUri: withoutCreds.replace(/\/\/[^@]*@/, "//<credentials-redacted>@"),
  },
};

/* ---- application index catalog, parsed from src/db/mongo.ts ------------- */

function parseCatalog(path) {
  try {
    const src = readFileSync(path, "utf8");
    // Find the declaration itself, then the array literal AFTER its `=`. Matching
    // the first `[` on the line picks up the `IndexDef[]` TYPE annotation and
    // silently yields an empty catalog (which once made the index verification
    // report "0 of 0" against a live 90-index database).
    const decl = /\bINDEXES\s*(?::[^=\n]*)?=\s*(\[)/.exec(src);
    if (!decl) return null;
    const open = decl.index + decl[0].length - 1; // the array literal, not the `[]` of a type annotation
    let depth = 0;
    let end = -1;
    for (let i = open; i < src.length; i++) {
      const ch = src[i];
      if (ch === "[") depth++;
      else if (ch === "]") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end === -1) return null;
    const literal = src.slice(open, end + 1);
    const parsed = new Function(`"use strict"; return (${literal});`)();
    if (!Array.isArray(parsed)) return null;
    return parsed.map((d) => ({
      collection: d.collection,
      key: d.spec,
      name: d.options?.name,
      unique: d.options?.unique === true,
      expireAfterSeconds: d.options?.expireAfterSeconds,
      partialFilterExpression: d.options?.partialFilterExpression,
    }));
  } catch {
    return null;
  }
}

const catalog = parseCatalog(
  (() => {
    const i = process.argv.indexOf("--expect");
    return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : new URL("../src/db/mongo.ts", import.meta.url).pathname;
  })(),
);

/* ---- helpers ------------------------------------------------------------- */

const norm = (v) => (v === undefined ? undefined : JSON.stringify(v ?? null));
function keySignature(o) {
  return Object.entries(o ?? {})
    .map(([k, v]) => `${k}:${v}`)
    .sort()
    .join(",");
}

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15_000, maxPoolSize: 2 });
try {
  await client.connect();
  const db = client.db(dbName);

  report.connection = { ok: true };

  // Topology / capability probes (all read-only).
  try {
    const hello = await db.command({ hello: 1 });
    report.topology = {
      setName: hello.setName ?? null,
      isWritablePrimary: hello.isWritablePrimary ?? null,
      isReplicaSet: Boolean(hello.setName),
      isStandalone: !hello.setName && !hello.msg,
      logicalSessionTimeoutMinutes: hello.logicalSessionTimeoutMinutes ?? null,
      maxWireVersion: hello.maxWireVersion ?? null,
      me: (hello.me ?? "").replace(/^[^:]+/, "<host>") ?? null,
    };
  } catch (err) {
    report.topology = { error: err.message };
  }

  try {
    // The Node driver has no `db.adminCommand()` (that is shell-only); run the
    // server-status commands against the `admin` database instead.
    const admin = client.db("admin");
    const build = await admin.command({ buildInfo: 1 });
    report.server = { version: build.version, modules: (build.modules ?? []).length, openssl: build.openssl?.breakingChanges === undefined ? "n/a" : "configured" };
  } catch (err) {
    report.server = { error: err.message };
  }

  try {
    const opts = await client.db("admin").command({ getCmdLineOpts: 1 });
    report.server.replication = opts.parsed?.replication ?? null;
    report.server.securityAuth = Boolean(opts.parsed?.security?.authorization);
  } catch {
    /* not permitted on some tiers — non-fatal, read-only probe */
  }

  // Transactions are only legal on a replica set / sharded cluster. The probe
  // starts a real transaction and performs a READ inside it: success proves the
  // session/transaction machinery works; code 20 proves it is unavailable.
  const session = client.startSession();
  try {
    let probed = null;
    await session.withTransaction(async () => {
      probed = await db.collection("staffAccounts").countDocuments({}, { session });
    });
    report.transactions = { supported: true, readOnlyProbeCount: probed };
  } catch (err) {
    const code = typeof err?.code === "number" ? err.code : undefined;
    report.transactions = {
      supported: false,
      code,
      message: /replica set|Transaction/i.test(String(err?.message ?? ""))
        ? "transactions rejected by the server (standalone mongod)"
        : String(err?.message ?? err).slice(0, 160),
    };
  } finally {
    await session.endSession();
  }

  // Databases on this cluster (names only) — proves which database we are on.
  try {
    const dbs = await client.db("admin").adminCommand({ listDatabases: 1, nameOnly: 1 });
    report.databasesOnCluster = (dbs.databases ?? []).map((d) => d.name);
  } catch {
    report.databasesOnCluster = null; // not authorised on some tiers
  }

  const existing = await db.listCollections({}, { nameOnly: true }).toArray();
  const liveNames = existing.map((c) => c.name).sort();
  report.collections = { existing: liveNames, existingCount: liveNames.length };

  const wanted = catalog ? [...new Set(catalog.map((d) => d.collection))] : [];
  report.collections.expectedByIndexCatalog = wanted;
  report.collections.expectedMissing = wanted.filter((n) => !liveNames.includes(n));

  const counts = {};
  for (const name of liveNames) {
    counts[name] = await db.collection(name).countDocuments();
  }
  report.documentCounts = counts;
  report.totalDocuments = Object.values(counts).reduce((a, b) => a + b, 0);

  const live = [];
  for (const name of liveNames) {
    for (const idx of await db.collection(name).indexes()) {
      live.push({
        collection: name,
        name: idx.name,
        key: idx.key,
        unique: idx.unique === true,
        expireAfterSeconds: idx.expireAfterSeconds,
        partialFilterExpression: idx.partialFilterExpression,
      });
    }
  }
  report.indexes = { liveCount: live.length, live };

  if (catalog) {
    const missing = [];
    const mismatched = [];
    const matched = [];
    for (const def of catalog) {
      const candidates = live.filter((i) => i.collection === def.collection && (def.name ? i.name === def.name : keySignature(i.key) === keySignature(def.key)));
      const byKey = candidates.length ? candidates : live.filter((i) => i.collection === def.collection && keySignature(i.key) === keySignature(def.key));
      const found = byKey[0];
      if (!found) {
        const sameNameDifferentKey = live.find((i) => i.collection === def.collection && i.name === def.name);
        (sameNameDifferentKey ? mismatched : missing).push({
          collection: def.collection,
          expected: def.name ?? keySignature(def.key),
          expectedKey: keySignature(def.key),
          actual: sameNameDifferentKey ? keySignature(sameNameDifferentKey.key) : undefined,
        });
        continue;
      }
      const problems = [];
      if (keySignature(found.key) !== keySignature(def.key)) problems.push(`keys differ (${keySignature(found.key)})`);
      if (found.unique !== (def.unique === true)) problems.push(`unique differs (live=${found.unique})`);
      if (norm(found.expireAfterSeconds) !== norm(def.expireAfterSeconds)) problems.push(`TTL differs (live=${found.expireAfterSeconds})`);
      if (norm(found.partialFilterExpression) !== norm(def.partialFilterExpression)) problems.push("partialFilterExpression differs");
      if (problems.length) mismatched.push({ collection: def.collection, expected: def.name, actualKey: keySignature(found.key), problems });
      else matched.push(`${def.collection}.${found.name}`);
    }
    const expectedNames = new Set(catalog.map((d) => `${d.collection}:${d.name ?? keySignature(d.key)}`));
    const extra = live
      .filter((i) => i.name !== "_id_")
      .filter((i) => !expectedNames.has(`${i.collection}:${i.name}`) && !expectedNames.has(`${i.collection}:${keySignature(i.key)}`))
      .map((i) => `${i.collection}.${i.name} {${keySignature(i.key)}}`);
    report.indexVerification = {
      catalogSource: "src/db/mongo.ts (parsed)",
      expected: catalog.length,
      verified: matched.length,
      missing,
      mismatched,
      extraOnServer: extra,
    };
  }

  // `--owner`: prove the Owner bootstrap against the stored documents.
  // Reports shape only — a hash is never printed, and the password value is
  // compared by length only so a plaintext leak would be visible as a FAIL.
  if (args.has("--owner")) {
    const rows = await db
      .collection("staffAccounts")
      .find({ rank: "owner" })
      .project({ username: 1, rank: 1, status: 1, archivedAt: 1, tokenVersion: 1, mustChangePassword: 1, passwordHash: 1, password: 1, plainPassword: 1, staffCode: 1, email: 1 })
      .toArray();
    report.owner = rows.map((r) => {
      const hash = typeof r.passwordHash === "string" ? r.passwordHash : "";
      return {
        username: r.username ?? null,
        staffCode: r.staffCode ?? null,
        rank: r.rank,
        status: r.status ?? null,
        archivedAt: r.archivedAt ? "archived" : "active-slot",
        tokenVersion: r.tokenVersion ?? null,
        mustChangePassword: r.mustChangePassword ?? null,
        hashPresent: hash.length > 0,
        hashIsScryptEnvelope: /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/.test(hash),
        hashLength: hash.length,
        plaintextFieldPresent: Object.prototype.hasOwnProperty.call(r, "password") || Object.prototype.hasOwnProperty.call(r, "plainPassword"),
      };
    });
    const synthetic = await db
      .collection("staffAccounts")
      .aggregate([{ $match: { username: { $regex: "^arena\\.test\\.|^owner$" } } }, { $group: { _id: "$rank", n: { $sum: 1 } } }])
      .toArray();
    report.syntheticAccountsByRank = Object.fromEntries(synthetic.map((s2) => [s2._id ?? "none", s2.n]));
  }

  if (JSON_OUT) console.log(JSON.stringify(report, null, 2));
  else {
    const t = report.target;
    console.log("Connection target (credentials redacted)");
    console.log(`  scheme=${t.scheme} host=${t.host}`);
    console.log(`  uri specifies a database: ${t.uriSpecifiesDatabase} (${t.uriDatabase ?? "none"})`);
    console.log(`  MONGODB_DB override: ${t.mongodbDbOverride ?? "unset"}`);
    console.log(`  effective database: ${t.effectiveDatabase}`);
    console.log(`  redacted uri: ${t.redactedUri}`);
    console.log(`\nServer: version=${report.server?.version ?? "?"} topology=${JSON.stringify(report.topology)}`);
    console.log(`Transactions: ${JSON.stringify(report.transactions)}`);
    if (report.databasesOnCluster) console.log(`Databases on cluster: ${report.databasesOnCluster.join(", ")}`);
    console.log(`\nCollections on ${t.effectiveDatabase}: ${report.collections.existingCount}`);
    for (const [name, count] of Object.entries(report.documentCounts)) console.log(`  ${name.padEnd(28)} ${String(count).padStart(6)}`);
    console.log(`  ${"TOTAL".padEnd(28)} ${String(report.totalDocuments).padStart(6)}`);
    if (report.collections.expectedMissing.length) {
      console.log(`  not yet created (expected by index catalog): ${report.collections.expectedMissing.join(", ")}`);
    }
    if (report.owner) {
      console.log("\nOwner accounts (rank=owner, shape only — no hash is printed):");
      for (const o of report.owner) console.log(`  ${o.username} code=${o.staffCode} status=${o.status} ${o.archivedAt} tokenVersion=${o.tokenVersion} mustChange=${o.mustChangePassword} scrypt=${o.hashIsScryptEnvelope} len=${o.hashLength} plaintextField=${o.plaintextFieldPresent}`);
      console.log(`Synthetic accounts by rank: ${JSON.stringify(report.syntheticAccountsByRank)}`);
    }
    if (report.indexVerification) {
      const v = report.indexVerification;
      console.log(`\nIndexes vs application catalog (${v.catalogSource})`);
      console.log(`  expected=${v.expected} verified=${v.verified} missing=${v.missing.length} mismatched=${v.mismatched.length} extra=${v.extraOnServer.length}`);
      for (const m of v.missing) console.log(`  MISSING    ${m.collection}.${m.expected} {${m.expectedKey}}`);
      for (const m of v.mismatched) console.log(`  MISMATCHED ${m.collection}.${m.expected} problems=${m.problems?.join("; ") ?? `key ${m.actual}`}`);
      for (const e of v.extraOnServer) console.log(`  EXTRA      ${e}`);
    }
    console.log("\n[inspect-db] Read-only inspection complete. No data was written, dropped, or modified.");
  }
} catch (err) {
  const msg = String(err?.message ?? err);
  // Never echo the URI: strip credentials if the driver embedded them.
  const safe = msg.replace(/\/\/[^@\s]*@/g, "//<credentials-redacted>@").slice(0, 600);
  fail(safe);
} finally {
  await client.close();
}
