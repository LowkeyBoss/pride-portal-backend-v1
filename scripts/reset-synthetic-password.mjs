#!/usr/bin/env node
/**
 * BREAK-GLASS password tooling for the SYNTHETIC verification accounts only.
 *
 * Why this exists: there is deliberately no "reset someone's password" endpoint
 * in this API (an Owner cannot read or set a member's password — only the
 * member can, through `POST /auth/password`). That is the correct security
 * posture for the product, but it also means an automated verification run
 * cannot sign back into accounts whose one-time password it generated in an
 * earlier run. This script is the narrow, auditable escape hatch used by the
 * verification pipeline.
 *
 * Hard limits, enforced before anything is written:
 *   - requires ARENA_BREAK_GLASS=1;
 *   - touches ONLY the configured seed-owner username and usernames that start
 *     with `arena.test.` (every other account is refused by name AND by a
 *     pre-flight count of the documents it would match);
 *   - writes nothing else: no status/rank/standing/permission changes, no
 *     deletes, no index or collection changes;
 *   - hashes with the app's own scrypt implementation (`src/lib/password-hasher.js`)
 *     so the stored shape is identical to a normal password change;
 *   - bumps `tokenVersion`, which revokes the account's live sessions, exactly
 *     like `POST /auth/password` does.
 *
 * Usage
 *   ARENA_BREAK_GLASS=1 node --env-file=.env scripts/reset-synthetic-password.mjs \
 *     --password '<new password>' [--owner-username owner] [--must-change=true|false] \
 *     [--staff-password '<password for arena.test.* accounts>']
 */
import { MongoClient } from "mongodb";
import { hashPassword } from "../src/lib/password-hasher.js";

const args = process.argv.slice(2);
// Both `--name=value` and `--name value` are accepted: the CI workflow (and the
// usage text above) uses the space form, and a parser that only understood `=`
// once produced an empty password, a silent 12-character validation failure, and
// a cascade of 401s in every later stage.
const arg = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  const i = args.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = args[i + 1];
  return next !== undefined && !next.startsWith("--") ? next : fallback;
};

if (process.env.ARENA_BREAK_GLASS !== "1") {
  console.error("[reset-synthetic-password] refused: set ARENA_BREAK_GLASS=1 to acknowledge this is verification tooling for synthetic accounts only.");
  process.exit(1);
}

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error("[reset-synthetic-password] MONGODB_URI is required.");
  process.exit(1);
}
function dbName() {
  if (process.env.MONGODB_DB) return process.env.MONGODB_DB;
  try {
    const path = new URL(uri.replace("mongodb+srv://", "https://").replace("mongodb://", "https://"))
      .pathname.replace(/^\//, "");
    if (path) return path.split("?")[0];
  } catch {
    /* fall through */
  }
  return "pridehaven";
}

const password = arg("password", "");
const staffPassword = arg("staff-password", password);
const ownerUsername = (arg("owner-username", process.env.SEED_OWNER_USERNAME || "owner") || "").toLowerCase().trim();
const mustChange = arg("must-change", "false") === "true";
const SYNTHETIC_PREFIX = "arena.test.";

if (password.length < 12 || staffPassword.length < 12) {
  console.error("[reset-synthetic-password] --password / --staff-password must be at least 12 characters.");
  process.exit(1);
}
if (!ownerUsername) {
  console.error("[reset-synthetic-password] an owner username is required.");
  process.exit(1);
}

const client = new MongoClient(uri);
try {
  await client.connect();
  const col = client.db(dbName()).collection("staffAccounts");

  const targets = [];
  const ownerDoc = await col.findOne({ username: ownerUsername, archivedAt: null });
  if (ownerDoc) targets.push({ _id: ownerDoc._id, username: ownerUsername, password, mustChangePassword: mustChange });
  const synthetic = await col.find({ username: { $regex: `^${SYNTHETIC_PREFIX.replace(/\./g, "\\.")}` } }).toArray();
  for (const row of synthetic) targets.push({ _id: row._id, username: row.username, password: staffPassword, mustChangePassword: false });

  if (!targets.length) {
    console.log("[reset-synthetic-password] no matching synthetic accounts — nothing to do.");
    process.exit(0);
  }
  // Refuse to touch anything that is not the seed owner or an `arena.test.*`
  // account, even if the regex above somehow matched more.
  const unsafe = targets.filter((t) => t.username !== ownerUsername && !String(t.username).startsWith(SYNTHETIC_PREFIX));
  if (unsafe.length) {
    console.error(`[reset-synthetic-password] refused: ${unsafe.length} matched account(s) are outside the synthetic allow-list.`);
    process.exit(1);
  }

  const now = new Date();
  for (const target of targets) {
    const current = await col.findOne({ _id: target._id });
    await col.updateOne(
      { _id: target._id },
      {
        $set: {
          passwordHash: await hashPassword(target.password),
          mustChangePassword: target.mustChangePassword === true,
          tokenVersion: (current?.tokenVersion ?? 0) + 1,
          updatedAt: now,
          updatedBy: "verification-tooling",
        },
        // Every previous session dies with the new tokenVersion, exactly like a
        // normal password change.
      },
    );
    await col.db.collection("staffSessions").updateMany({ staffId: target._id, revokedAt: null }, { $set: { revokedAt: now } });
    console.log(`[reset-synthetic-password] ${target.username}: password reset (sessions revoked)`);
  }
  console.log(`[reset-synthetic-password] ${targets.length} synthetic account(s) updated; no other document was touched.`);
} finally {
  await client.close();
}
