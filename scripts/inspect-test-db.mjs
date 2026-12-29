#!/usr/bin/env node
/**
 * TEST-ONLY database inspector for the Pride Haven Staff Portal backend.
 * ======================================================================
 * Prints safe metadata about a TEST database: collection names, document
 * counts, and indexes (including TTL and unique indexes). It NEVER prints
 * document contents, credentials, password hashes, or tokens.
 *
 * Usage:
 *   TEST_MONGODB_URI="mongodb+srv://USER:PASS@cluster.../pridehaven_test?..." \
 *     node scripts/inspect-test-db.mjs
 *
 * Optional:
 *   TEST_MONGODB_DB  Override the database name (must still contain "test").
 *
 * Safety rails are identical to scripts/seed-test-data.mjs:
 *   - requires TEST_MONGODB_URI; never reads MONGODB_URI
 *   - refuses database names that do not contain "test"
 *   - refuses malformed URIs and NODE_ENV=production
 *   - never prints the connection string (host only, password masked)
 */
import { MongoClient } from "mongodb";

function refuse(message) {
  console.error(`[inspect-test-db] REFUSED: ${message}`);
  process.exit(1);
}

if (process.env.NODE_ENV === "production") {
  refuse("NODE_ENV=production. This script is test-only and must never run in production.");
}

const TEST_URI = (process.env.TEST_MONGODB_URI ?? "").trim();
if (!TEST_URI) {
  if ((process.env.MONGODB_URI ?? "").trim()) {
    refuse(
      "TEST_MONGODB_URI is not set. MONGODB_URI is present but this script NEVER uses it. " +
        "Provide TEST_MONGODB_URI explicitly.",
    );
  }
  refuse("TEST_MONGODB_URI is required. This script never falls back to MONGODB_URI.");
}

if (!/^mongodb(\+srv)?:\/\//.test(TEST_URI)) {
  refuse("TEST_MONGODB_URI is malformed. Expected mongodb:// or mongodb+srv:// with a host.");
}

let parsedUrl;
try {
  parsedUrl = new URL(TEST_URI.replace("mongodb+srv://", "https://").replace("mongodb://", "https://"));
  if (!parsedUrl.hostname) throw new Error("missing host");
} catch {
  refuse("TEST_MONGODB_URI is malformed. Expected mongodb:// or mongodb+srv:// with a host.");
}

const explicitDb = (process.env.TEST_MONGODB_DB ?? "").trim();
const uriDb = parsedUrl.pathname.replace(/^\//, "").split("?")[0];
const DB_NAME = explicitDb || uriDb || "pridehaven";

if (!/test/i.test(DB_NAME)) {
  refuse(
    `Database name "${DB_NAME}" does not contain "test". ` +
      "This script only inspects disposable test databases (e.g. pridehaven_test).",
  );
}

const KNOWN_COLLECTIONS = [
  "staffAccounts",
  "staffSessions",
  "loginEvents",
  "rateLimitHits",
  "permissionOverrides",
  "auditLogs",
  "staffActivity",
  "staffRecords",
  "staffHistory",
  "evaluationTemplates",
  "evaluations",
  "evaluationSchedules",
  "trainingModules",
  "trainingAssignments",
  "documents",
  "documentRevisions",
  "documentCollaborators",
  "documentBookmarks",
  "teams",
  "teamMembers",
  "teamBulletins",
  "commendations",
  "announcements",
  "announcementReads",
  "requests",
  "suggestions",
  "suggestionVotes",
  "calendarEvents",
  "notifications",
  "changelogs",
  "applications",
  "applicationSubmissions",
  "profileLinks",
  "backgrounds",
];

// Dry-run validation above never opens a connection. Actual test I/O must
// stay on a single loopback node, even if a remote DB name contains "test".
if (parsedUrl.protocol !== 'mongodb:' || !['127.0.0.1','[::1]'].includes(parsedUrl.hostname)) refuse('Only a disposable loopback MongoDB instance is permitted.');
const client = new MongoClient(TEST_URI, { directConnection: true, serverSelectionTimeoutMS: 10_000 });

try {
  await client.connect();
  const db = client.db(DB_NAME);
  if (!/test/i.test(db.databaseName)) {
    refuse(`Connected database "${db.databaseName}" does not contain "test" — aborting.`);
  }

  console.log(`[inspect-test-db] host=${parsedUrl.hostname} database=${db.databaseName}`);
  console.log("[inspect-test-db] Metadata only — no document contents are printed.\n");

  const existing = await db.listCollections({}, { nameOnly: true }).toArray();
  const names = [...new Set([...KNOWN_COLLECTIONS, ...existing.map((c) => c.name)])].sort();

  console.log("Collections (document counts):");
  let total = 0;
  for (const name of names) {
    const count = await db.collection(name).countDocuments();
    total += count;
    console.log(`  ${name.padEnd(26)} ${String(count).padStart(5)}`);
  }
  console.log(`  ${"TOTAL".padEnd(26)} ${String(total).padStart(5)}`);

  console.log("\nIndexes:");
  for (const name of names) {
    const idx = await db.collection(name).indexes();
    const custom = idx.filter((i) => i.name !== "_id_");
    if (!custom.length) continue;
    for (const i of custom) {
      const flags = [
        i.unique ? "UNIQUE" : null,
        i.expireAfterSeconds !== undefined ? `TTL ${i.expireAfterSeconds}s` : null,
        i.partialFilterExpression ? "partial" : null,
      ]
        .filter(Boolean)
        .join(", ");
      const keys = Object.entries(i.key)
        .map(([k, v]) => `${k}:${v}`)
        .join(", ");
      console.log(`  ${name.padEnd(26)} ${String(i.name).padEnd(18)} {${keys}}${flags ? `  [${flags}]` : ""}`);
    }
  }

  const ttl = [];
  for (const name of names) {
    for (const i of await db.collection(name).indexes()) {
      if (i.expireAfterSeconds !== undefined) ttl.push(`${name}.${i.name} (expireAfterSeconds=${i.expireAfterSeconds})`);
    }
  }
  console.log(`\nTTL indexes: ${ttl.length ? ttl.join("; ") : "none"}`);
  console.log("\n[inspect-test-db] Done.");
} catch (err) {
  console.error(`[inspect-test-db] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await client.close();
}
