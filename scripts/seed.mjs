#!/usr/bin/env node
/** Explicit target only. --count-only never writes or creates indexes.
 * Production procedure and private credential handoff: handoff/launch/README.md.
 */
import { MongoClient } from "mongodb";
import { randomBytes } from "crypto";
import { hashPassword } from "../src/lib/password-hasher.js";

const countOnly =
  process.argv.length === 3 && process.argv[2] === "--count-only";
if (process.argv.length !== (countOnly ? 3 : 2))
  throw new Error("Unsupported bootstrap operation");
const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB?.trim();
let target;
try {
  target = new URL(uri);
} catch {
  throw new Error("Explicit MongoDB target required");
}
if (
  !dbName ||
  !/^[a-zA-Z0-9_-]+$/.test(dbName) ||
  ["admin", "local", "config"].includes(dbName.toLowerCase())
)
  throw new Error("Explicit application database required");
if (target.pathname.length > 1 && target.pathname !== "/" + dbName)
  throw new Error("Conflicting database names");
const local =
  target.protocol === "mongodb:" &&
  ["127.0.0.1", "[::1]"].includes(target.hostname);
if (
  !local &&
  (target.protocol !== "mongodb+srv:" ||
    !target.hostname.endsWith(".mongodb.net") ||
    [...target.searchParams.keys()].some((key) => !["retrywrites", "w", "appname", "authsource", "authmechanism"].includes(key.toLowerCase())) ||
    process.env.CI ||
    process.env.VERCEL ||
    target.hostname !== process.env.APPROVED_ATLAS_HOST ||
    dbName !== process.env.APPROVED_ATLAS_DATABASE ||
    !process.env.APPROVED_BACKUP_REFERENCE?.trim())
) {
  throw new Error(
    "Hosted bootstrap requires a separately verified Atlas target and backup, outside CI/deployments",
  );
}
const username = process.env.SEED_OWNER_USERNAME?.trim().toLowerCase();
const password = process.env.SEED_OWNER_PASSWORD;
const displayName =
  process.env.SEED_OWNER_DISPLAY_NAME?.trim() ||
  (local ? "Fixture Owner" : null);
const email = process.env.SEED_OWNER_EMAIL?.trim() || null;
if (
  !countOnly &&
  (!username ||
    !displayName ||
    (!local && !email) ||
    !password ||
    password.length < (local ? 12 : 24))
)
  throw new Error(
    "Explicit identity and private temporary credential required",
  );
let client;
try {
  client = new MongoClient(
    uri,
    local ? { directConnection: true } : { tls: true },
  );
  await client.connect();
  const col = client.db(dbName).collection("staffAccounts");
  const count = await col.countDocuments({ rank: "owner", archivedAt: null });
  if (countOnly) {
    console.log(`Non-archived Owner count: ${count}`);
  } else if (count !== 0) {
    throw new Error("Owner already exists");
  } else {
    // This unique partial index closes the race between two first-run seed jobs
    // with different usernames. Re-running createIndex with the same definition
    // is idempotent and matches the runtime index catalog.
    await col.createIndex(
      { rank: 1, archivedAt: 1 },
      {
        unique: true,
        name: "active_owner_uq",
        partialFilterExpression: { rank: "owner", archivedAt: null },
      },
    );

    if (await col.findOne({ username }, { projection: { _id: 1 } }))
      throw new Error("Username already taken");
    const top = await col.find({}).sort({ staffCode: -1 }).limit(1).toArray();
    const last = top[0]?.staffCode ?? "PH-0000";
    const n = Number(String(last).replace("PH-", "")) || 0;
    const staffCode = `PH-${String(n + 1).padStart(4, "0")}`;
    const now = new Date();

    const doc = {
      _id: `staff_${randomBytes(12).toString("hex")}`,
      staffCode,
      username,
      email,
      displayName,
      passwordHash: await hashPassword(password),
      rank: "owner",
      status: "active",
      standing: "good",
      standingReason: null,
      statusSince: now,
      mustChangePassword: true,
      tokenVersion: 1,
      discordId: null,
      discordUsername: null,
      avatarUrl: null,
      bannerUrl: null,
      birthday: null,
      timezone: null,
      pronouns: null,
      bio: null,
      joinedAt: now,
      lastActiveAt: null,
      settings: {},
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      createdBy: null,
      updatedBy: null,
    };
    await col.insertOne(doc);
    console.log("One Owner created.");
    console.log("The owner must change their password on first login.");
  }
} catch {
  console.error(
    "Owner preflight or provisioning refused/failed. Do not retry without checking the Owner count.",
  );
  process.exitCode = 1;
} finally {
  await client?.close();
}
