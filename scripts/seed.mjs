#!/usr/bin/env node
/**
 * Seed the Pride Haven backend with its initial owner account.
 *
 * Usage:
 *   npm run seed
 *
 * Reads MONGODB_URI / MONGODB_DB plus:
 *   SEED_OWNER_USERNAME      (default: owner)
 *   SEED_OWNER_PASSWORD      (required, min 12 chars)
 *   SEED_OWNER_DISPLAY_NAME  (default: Portal Owner)
 *   SEED_OWNER_EMAIL         (optional)
 *
 * Safe to re-run: exits without changes if an owner already exists or the
 * username is taken.
 */
import { MongoClient } from "mongodb";
import { randomBytes } from "crypto";
import { hashPassword } from "../src/lib/password-hasher.js";

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error("MONGODB_URI is required.");
  process.exit(1);
}

function dbName() {
  if (process.env.MONGODB_DB) return process.env.MONGODB_DB;
  try {
    const path = new URL(uri.replace("mongodb+srv://", "https://").replace("mongodb://", "https://"))
      .pathname.replace(/^\//, "");
    if (path) return path;
  } catch {
    /* ignore */
  }
  return "pridehaven";
}

const username = (process.env.SEED_OWNER_USERNAME ?? "owner").toLowerCase().trim();
const password = process.env.SEED_OWNER_PASSWORD ?? "";
const displayName = process.env.SEED_OWNER_DISPLAY_NAME ?? "Portal Owner";
const email = process.env.SEED_OWNER_EMAIL ?? null;

if (password.length < 12) {
  console.error("SEED_OWNER_PASSWORD must be at least 12 characters.");
  process.exit(1);
}

const client = new MongoClient(uri);
try {
  await client.connect();
  const col = client.db(dbName()).collection("staffAccounts");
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

  const existingOwner = await col.findOne({ rank: "owner", archivedAt: null });
  if (existingOwner) {
    console.log(`An owner already exists (${existingOwner.username}). No changes made.`);
    process.exit(0);
  }
  const taken = await col.findOne({ username });
  if (taken) {
    console.log(`Username "${username}" is already taken. No changes made.`);
    process.exit(0);
  }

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
  console.log(`Owner account created: ${username} (${staffCode}).`);
  console.log("The owner must change their password on first login.");
} finally {
  await client.close();
}
