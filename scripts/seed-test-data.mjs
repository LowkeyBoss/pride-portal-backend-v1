#!/usr/bin/env node
/**
 * TEST-ONLY data seeder for the Pride Haven Staff Portal backend.
 * ================================================================
 * NEVER RUN THIS AGAINST PRODUCTION. It is hard-wired to `TEST_MONGODB_URI`
 * and refuses to touch any database whose name does not contain "test".
 *
 * What it creates (all fictional, obviously fake data):
 *   - 10 staff accounts covering every rank/status combination
 *     (owner, admin, senior mod, mod, junior mod, regular member, disabled,
 *     suspended, terminated, archived staff)
 *   - sessions, login events, rate-limit samples, permission overrides
 *   - audit logs, staff activity, staff records, staff history
 *   - evaluation templates/evaluations/evaluation schedules
 *   - training modules + training assignments
 *   - documents + document revisions + collaborators + bookmarks
 *   - teams + team members + team bulletins + commendations
 *   - announcements + reads, requests, suggestions + votes
 *   - calendar events, notifications, changelogs
 *   - application form + submissions, profile links, backgrounds/media metadata
 *   - the same indexes the app creates at runtime (kept in sync with
 *     src/db/mongo.ts) including TTL and unique indexes
 *
 * Usage (exactly one variable is required):
 *   TEST_MONGODB_URI="mongodb+srv://USER:PASS@cluster.../pridehaven_test?..." \
 *     node scripts/seed-test-data.mjs
 *
 * Optional:
 *   SEED_DRY_RUN=1   Validate configuration and print the plan without
 *                    connecting to any database.
 *   SEED_RESET=1     Drop the target TEST database first (still refused
 *                    unless the name contains "test").
 *   TEST_MONGODB_DB  Override the database name (must still contain "test").
 *
 * Safety rails (all enforced BEFORE any connection is attempted):
 *   1. Requires TEST_MONGODB_URI. NEVER reads MONGODB_URI — if MONGODB_URI is
 *      set and TEST_MONGODB_URI is not, the script says so and exits.
 *   2. Refuses any URI whose database name does not contain "test".
 *   3. Refuses to run with NODE_ENV=production.
 *   4. Refuses malformed URIs (must be mongodb:// or mongodb+srv://).
 *   5. Re-checks the connected database name before writing anything.
 *   6. Never prints the connection string, only a password-masked host.
 *
 * Idempotent: documents use deterministic ids and are upserted, so re-running
 * refreshes the same fixture set instead of duplicating it.
 */
import { MongoClient } from "mongodb";
import { scrypt, randomBytes } from "crypto";
import { promisify } from "util";

const scryptAsync = promisify(scrypt);

/* ------------------------------ safety rails ------------------------- */

function refuse(message) {
  console.error(`[seed-test-data] REFUSED: ${message}`);
  process.exit(1);
}

if (process.env.NODE_ENV === "production") {
  refuse("NODE_ENV=production. This script is test-only and must never run in production.");
}

const TEST_URI = (process.env.TEST_MONGODB_URI ?? "").trim();
if (!TEST_URI) {
  if ((process.env.MONGODB_URI ?? "").trim()) {
    refuse(
      "TEST_MONGODB_URI is not set. MONGODB_URI is present but this script NEVER uses it " +
        "(it may point at production). Provide TEST_MONGODB_URI explicitly.",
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

function dbNameFromUri(uri) {
  const path = parsedUrl.pathname.replace(/^\//, "");
  return path ? path.split("?")[0] : "";
}

const explicitDb = (process.env.TEST_MONGODB_DB ?? "").trim();
const uriDb = dbNameFromUri(TEST_URI);
const DB_NAME = explicitDb || uriDb || "pridehaven";

if (!/test/i.test(DB_NAME)) {
  refuse(
    `Database name "${DB_NAME}" does not contain "test". ` +
      "This script only seeds disposable test databases (e.g. pridehaven_test).",
  );
}
if (!explicitDb && uriDb && uriDb !== "pridehaven_test") {
  refuse(
    `TEST_MONGODB_URI points at database "${uriDb}", expected "pridehaven_test". ` +
      "Set TEST_MONGODB_DB explicitly if you really mean a differently named test database.",
  );
}

function maskUri(uri) {
  return uri.replace(/\/\/([^@/]+)@/, (m, creds) => {
    const user = creds.split(":")[0];
    return `//${user}:***@`;
  });
}
const HOST_LABEL = (() => {
  try {
    return parsedUrl.hostname;
  } catch {
    return "unknown-host";
  }
})();

if ((process.env.SEED_DRY_RUN ?? "") === "1") {
  console.log("[seed-test-data] DRY RUN — configuration accepted, nothing will be written.");
  console.log(`[seed-test-data] host=${HOST_LABEL} database=${DB_NAME}`);
  console.log("[seed-test-data] Would upsert fictional fixtures into 34 collections and create indexes.");
  process.exit(0);
}

/* ----------------------------- password hash ------------------------- */
/* Mirrors src/lib/auth.ts hashPassword(): scrypt$<salt>$<hex>, 64-byte key. */
async function hashPassword(pw) {
  const salt = randomBytes(16).toString("hex");
  const derived = await scryptAsync(pw, salt, 64);
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

/* --------------------------- indexes (runtime parity) ---------------- */
/* Keep in sync with INDEXES in src/db/mongo.ts. */
const INDEXES = [
  { collection: "staffAccounts", spec: { username: 1 }, options: { unique: true, name: "username_uq" } },
  { collection: "staffAccounts", spec: { staffCode: 1 }, options: { unique: true, name: "staff_code_uq" } },
  {
    collection: "staffAccounts",
    spec: { discordId: 1 },
    options: { unique: true, name: "discord_uq", partialFilterExpression: { discordId: { $type: "string" } } },
  },
  { collection: "staffAccounts", spec: { rank: 1 }, options: { name: "rank_idx" } },
  { collection: "staffAccounts", spec: { status: 1 }, options: { name: "status_idx" } },
  { collection: "staffSessions", spec: { staffId: 1 }, options: { name: "staff_idx" } },
  { collection: "staffSessions", spec: { revokedAt: 1 }, options: { name: "active_idx" } },
  { collection: "staffSessions", spec: { absoluteExpiresAt: 1 }, options: { expireAfterSeconds: 0, name: "ttl_expires" } },
  { collection: "loginEvents", spec: { staffId: 1 }, options: { name: "staff_idx" } },
  { collection: "loginEvents", spec: { createdAt: -1, _id: -1 }, options: { name: "created_idx" } },
  { collection: "rateLimitHits", spec: { expiresAt: 1 }, options: { expireAfterSeconds: 0, name: "ttl_expires" } },
  { collection: "rateLimitHits", spec: { bucket: 1, createdAt: 1 }, options: { name: "bucket_idx" } },
  {
    collection: "permissionOverrides",
    spec: { scope: 1, subject: 1, permission: 1 },
    options: { unique: true, name: "override_uq" },
  },
  { collection: "auditLogs", spec: { createdAt: -1, _id: -1 }, options: { name: "created_idx" } },
  { collection: "auditLogs", spec: { actorId: 1 }, options: { name: "actor_idx" } },
  { collection: "auditLogs", spec: { action: 1 }, options: { name: "action_idx" } },
  { collection: "staffActivity", spec: { createdAt: -1 }, options: { name: "created_idx" } },
  { collection: "staffActivity", spec: { staffId: 1, createdAt: -1 }, options: { name: "staff_idx" } },
  { collection: "staffRecords", spec: { staffId: 1, createdAt: -1 }, options: { name: "staff_idx" } },
  { collection: "staffHistory", spec: { staffId: 1, occurredAt: -1 }, options: { name: "staff_idx" } },
  { collection: "evaluations", spec: { staffId: 1, createdAt: -1 }, options: { name: "staff_idx" } },
  { collection: "evaluationSchedules", spec: { staffId: 1 }, options: { unique: true, name: "staff_uq" } },
  { collection: "trainingModules", spec: { slug: 1 }, options: { unique: true, name: "slug_uq" } },
  {
    collection: "trainingAssignments",
    spec: { staffId: 1, moduleId: 1 },
    options: { unique: true, name: "assignment_uq" },
  },
  { collection: "documents", spec: { slug: 1 }, options: { unique: true, name: "slug_uq" } },
  { collection: "documents", spec: { category: 1, status: 1 }, options: { name: "category_idx" } },
  {
    collection: "documentRevisions",
    spec: { documentId: 1, version: -1 },
    options: { unique: true, name: "revision_uq" },
  },
  { collection: "documentCollaborators", spec: { documentId: 1 }, options: { name: "doc_idx" } },
  { collection: "documentCollaborators", spec: { staffId: 1 }, options: { name: "staff_idx" } },
  { collection: "documentBookmarks", spec: { staffId: 1 }, options: { name: "staff_idx" } },
  { collection: "teams", spec: { slug: 1 }, options: { unique: true, name: "slug_uq" } },
  { collection: "teamMembers", spec: { teamId: 1 }, options: { name: "team_idx" } },
  { collection: "teamBulletins", spec: { teamId: 1, createdAt: -1 }, options: { name: "team_idx" } },
  { collection: "commendations", spec: { staffId: 1, createdAt: -1 }, options: { name: "staff_idx" } },
  { collection: "announcements", spec: { status: 1, createdAt: -1 }, options: { name: "status_idx" } },
  { collection: "announcementReads", spec: { announcementId: 1 }, options: { name: "ann_idx" } },
  { collection: "requests", spec: { status: 1, createdAt: -1 }, options: { name: "status_idx" } },
  { collection: "suggestions", spec: { status: 1, createdAt: -1 }, options: { name: "status_idx" } },
  { collection: "suggestionVotes", spec: { suggestionId: 1 }, options: { name: "sug_idx" } },
  { collection: "calendarEvents", spec: { startsAt: 1 }, options: { name: "start_idx" } },
  { collection: "notifications", spec: { staffId: 1, createdAt: -1 }, options: { name: "staff_idx" } },
  { collection: "changelogs", spec: { releasedAt: -1 }, options: { name: "released_idx" } },
  { collection: "applications", spec: { slug: 1 }, options: { unique: true, name: "slug_uq" } },
  {
    collection: "applicationSubmissions",
    spec: { applicationId: 1, createdAt: -1 },
    options: { name: "app_idx" },
  },
  { collection: "applicationSubmissions", spec: { createdAt: -1, _id: -1 }, options: { name: "created_idx" } },
  { collection: "profileLinks", spec: { staffId: 1 }, options: { name: "staff_idx" } },
  { collection: "backgrounds", spec: { ownerId: 1 }, options: { name: "owner_idx" } },
];

/* ------------------------------ fake data ---------------------------- */

const DAY = 86_400_000;
const now = new Date();
const daysAgo = (n) => new Date(now.getTime() - n * DAY);
const daysFromNow = (n) => new Date(now.getTime() + n * DAY);
const mmdd = (d) => `${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;

const TEST_PASSWORD = randomBytes(32).toString('base64url');

const AVATAR = (n) => `https://res.cloudinary.com/demo/image/upload/v1/pridehaven-test/avatar-${n}.png`;
const BANNER = (n) => `https://res.cloudinary.com/demo/image/upload/v1/pridehaven-test/banner-${n}.png`;

function staffAccount(id, code, username, displayName, rank, status, overrides = {}) {
  return {
    _id: id,
    staffCode: code,
    username,
    email: overrides.email ?? null,
    displayName,
    passwordHash: overrides.passwordHash, // filled asynchronously below
    rank,
    status,
    standing: overrides.standing ?? "good",
    standingReason: overrides.standingReason ?? null,
    statusSince: overrides.statusSince ?? daysAgo(120),
    mustChangePassword: false,
    tokenVersion: 1,
    discordId: overrides.discordId ?? null,
    discordUsername: overrides.discordUsername ?? null,
    avatarUrl: overrides.avatarUrl ?? null,
    bannerUrl: overrides.bannerUrl ?? null,
    birthday: overrides.birthday ?? null,
    timezone: overrides.timezone ?? "UTC",
    pronouns: overrides.pronouns ?? null,
    bio: overrides.bio ?? "Fictional test account created by scripts/seed-test-data.mjs.",
    joinedAt: overrides.joinedAt ?? daysAgo(365),
    lastActiveAt: overrides.lastActiveAt ?? daysAgo(1),
    settings: overrides.settings ?? {
      appearance: { theme: "system", accent: "pride", backgroundId: null },
      language: "en",
      notifications: { announcements: true, mentions: true, evaluations: true },
    },
    archivedAt: overrides.archivedAt ?? null,
    createdAt: overrides.joinedAt ?? daysAgo(365),
    updatedAt: daysAgo(2),
    createdBy: null,
    updatedBy: null,
  };
}

const S = {
  owner: "staff_test_owner",
  admin: "staff_test_admin",
  senior: "staff_test_senior",
  mod: "staff_test_mod",
  junior: "staff_test_junior",
  member: "staff_test_member",
  disabled: "staff_test_disabled",
  suspended: "staff_test_suspended",
  terminated: "staff_test_terminated",
  archived: "staff_test_archived",
};

function buildFixtures(passwordHash) {
  const staffAccounts = [
    staffAccount(S.owner, "PH-9001", "test.owner", "Test Owner", "owner", "active", {
      email: "owner@test.pridehaven.invalid",
      discordId: "900000000000000001",
      discordUsername: "test_owner_fake",
      avatarUrl: AVATAR("owner"),
      bannerUrl: BANNER("owner"),
      birthday: mmdd(daysFromNow(5)),
      timezone: "America/Tijuana",
      pronouns: "they/them",
      bio: "Fictional owner account (TEST DATA — not a real person).",
      settings: {
        appearance: { theme: "dark", accent: "sunset", backgroundId: "bg_test_nebula" },
        language: "en",
        notifications: { announcements: true, mentions: true, evaluations: false },
      },
    }),
    staffAccount(S.admin, "PH-9002", "test.admin", "Test Admin", "admin", "active", {
      email: "admin@test.pridehaven.invalid",
      discordId: "900000000000000002",
      discordUsername: "test_admin_fake",
      avatarUrl: AVATAR("admin"),
      birthday: mmdd(daysFromNow(12)),
      pronouns: "she/her",
      joinedAt: daysAgo(300),
    }),
    staffAccount(S.senior, "PH-9003", "test.senior", "Test Senior Mod", "senior_mod", "active", {
      email: "senior@test.pridehaven.invalid",
      discordId: "900000000000000003",
      discordUsername: "test_senior_fake",
      avatarUrl: AVATAR("senior"),
      birthday: mmdd(daysFromNow(20)),
      pronouns: "he/him",
      joinedAt: daysAgo(250),
    }),
    staffAccount(S.mod, "PH-9004", "test.mod", "Test Mod", "moderator", "active", {
      email: "mod@test.pridehaven.invalid",
      discordId: "900000000000000004",
      discordUsername: "test_mod_fake",
      joinedAt: daysAgo(200),
    }),
    staffAccount(S.junior, "PH-9005", "test.junior", "Test Junior Mod", "junior_mod", "active", {
      email: "junior@test.pridehaven.invalid",
      discordId: "900000000000000005",
      discordUsername: "test_junior_fake",
      joinedAt: daysAgo(90),
    }),
    staffAccount(S.member, "PH-9006", "test.member", "Test Regular Member", "junior_mod", "active", {
      email: "member@test.pridehaven.invalid",
      discordId: "900000000000000006",
      discordUsername: "test_member_fake",
      standing: "monitoring",
      standingReason: "TEST DATA: watching brief after an activity dip.",
      joinedAt: daysAgo(60),
    }),
    staffAccount(S.disabled, "PH-9007", "test.disabled", "Test Disabled Account", "junior_mod", "disabled", {
      email: "disabled@test.pridehaven.invalid",
      discordId: "900000000000000007",
      discordUsername: "test_disabled_fake",
      statusSince: daysAgo(30),
      joinedAt: daysAgo(180),
    }),
    staffAccount(S.suspended, "PH-9008", "test.suspended", "Test Suspended Account", "moderator", "suspended", {
      email: "suspended@test.pridehaven.invalid",
      discordId: "900000000000000008",
      discordUsername: "test_suspended_fake",
      standing: "probation",
      standingReason: "TEST DATA: 14-day suspension for inactivity on reports.",
      statusSince: daysAgo(7),
      joinedAt: daysAgo(220),
    }),
    staffAccount(S.terminated, "PH-9009", "test.terminated", "Test Terminated Account", "senior_mod", "terminated", {
      email: "terminated@test.pridehaven.invalid",
      discordId: "900000000000000009",
      discordUsername: "test_terminated_fake",
      standing: "final",
      standingReason: "TEST DATA: employment terminated in this fixture.",
      statusSince: daysAgo(45),
      joinedAt: daysAgo(400),
      lastActiveAt: daysAgo(46),
    }),
    staffAccount(S.archived, "PH-9010", "test.archived", "Test Archived Staff", "moderator", "active", {
      email: "archived@test.pridehaven.invalid",
      discordId: "900000000000000010",
      discordUsername: "test_archived_fake",
      archivedAt: daysAgo(60),
      statusSince: daysAgo(60),
      joinedAt: daysAgo(500),
      lastActiveAt: daysAgo(61),
    }),
  ].map((a) => ({ ...a, passwordHash }));

  const staffSessions = [
    {
      _id: "sess_test_owner_active",
      staffId: S.owner,
      tokenVersion: 1,
      userAgent: "Mozilla/5.0 (Windows NT 10.0) FakeTestBrowser/1.0",
      ip: "203.0.113.10",
      label: "test: active owner session",
      trusted: true,
      createdAt: daysAgo(0),
      lastSeenAt: new Date(),
      absoluteExpiresAt: daysFromNow(11),
      revokedAt: null,
      impersonatingId: null,
      impersonationMode: null,
      impersonationStartedAt: null,
    },
    {
      _id: "sess_test_admin_revoked",
      staffId: S.admin,
      tokenVersion: 1,
      userAgent: "Mozilla/5.0 (Macintosh) FakeTestBrowser/1.0",
      ip: "203.0.113.11",
      label: "test: revoked session (password change)",
      trusted: false,
      createdAt: daysAgo(3),
      lastSeenAt: daysAgo(3),
      absoluteExpiresAt: daysFromNow(8),
      revokedAt: daysAgo(2),
      impersonatingId: null,
      impersonationMode: null,
      impersonationStartedAt: null,
    },
    {
      _id: "sess_test_mod_idle",
      staffId: S.mod,
      tokenVersion: 1,
      userAgent: "FakeNativeClient/0.9",
      ip: "203.0.113.12",
      label: "test: idle session (lastSeenAt beyond idle timeout)",
      trusted: false,
      createdAt: daysAgo(2),
      lastSeenAt: daysAgo(2),
      absoluteExpiresAt: daysFromNow(10),
      revokedAt: null,
      impersonatingId: null,
      impersonationMode: null,
      impersonationStartedAt: null,
    },
  ];

  const loginEvents = [
    ["login_test_001", S.owner, "test.owner", true, null, daysAgo(0)],
    ["login_test_002", S.admin, "test.admin", true, null, daysAgo(1)],
    ["login_test_003", null, "ghost-user", false, "unknown_account", daysAgo(1)],
    ["login_test_004", S.mod, "test.mod", false, "bad_password", daysAgo(1)],
    ["login_test_005", S.suspended, "test.suspended", false, "suspended", daysAgo(2)],
    ["login_test_006", S.disabled, "test.disabled", false, "disabled", daysAgo(3)],
    ["login_test_007", S.terminated, "test.terminated", false, "terminated", daysAgo(4)],
    ["login_test_008", S.junior, "test.junior", true, null, daysAgo(5)],
  ].map(([id, staffId, identifier, success, reason, at]) => ({
    _id: id,
    staffId,
    identifier,
    success,
    reason,
    ip: "203.0.113.50",
    userAgent: "Mozilla/5.0 (X11; Linux x86_64) FakeTestBrowser/1.0",
    method: "password",
    createdAt: at,
  }));

  const rateLimitHits = [
    {
      _id: "login:ip:203.0.113.50::1767225600000",
      bucket: "login:ip:203.0.113.50",
      windowStart: daysFromNow(0),
      count: 3,
      expiresAt: daysFromNow(1),
    },
    {
      _id: "media:sign:staff_test_junior::1767225600000",
      bucket: "media:sign:staff_test_junior",
      windowStart: daysFromNow(0),
      count: 1,
      expiresAt: daysFromNow(1),
    },
  ];

  const permissionOverrides = [
    {
      _id: "ovr_test_rank_mod_records",
      scope: "rank",
      subject: "moderator",
      permission: "create:records",
      effect: "allow",
      createdAt: daysAgo(40),
      createdBy: S.owner,
    },
    {
      _id: "ovr_test_user_mod_announcements",
      scope: "user",
      subject: S.mod,
      permission: "create:announcements",
      effect: "allow",
      createdAt: daysAgo(20),
      createdBy: S.admin,
    },
    {
      _id: "ovr_test_user_member_upload_deny",
      scope: "user",
      subject: S.member,
      permission: "upload:media",
      effect: "deny",
      createdAt: daysAgo(10),
      createdBy: S.admin,
    },
  ];

  const auditLogs = [
    ["aud_test_001", S.owner, null, "auth.login", "staff", S.owner, "moderate", {}, daysAgo(0)],
    ["aud_test_002", S.admin, null, "auth.login", "staff", S.admin, "moderate", {}, daysAgo(1)],
    ["aud_test_003", S.admin, S.junior, "auth.impersonation_started", "staff", S.junior, "critical", { mode: "read_only" }, daysAgo(2)],
    ["aud_test_004", S.admin, S.junior, "auth.impersonation_stopped", "staff", S.junior, "critical", {}, daysAgo(2)],
    ["aud_test_005", S.admin, null, "staff.created", "staff", S.junior, "high", { rank: "junior_mod" }, daysAgo(90)],
    ["aud_test_006", S.owner, null, "staff.rank_changed", "staff", S.mod, "high", { from: "junior_mod", to: "moderator" }, daysAgo(80)],
    ["aud_test_007", S.admin, null, "staff.status_changed", "staff", S.suspended, "high", { status: "suspended" }, daysAgo(7)],
    ["aud_test_008", S.senior, null, "documents.published", "document", "doc_test_handbook", "moderate", { version: 3 }, daysAgo(12)],
    ["aud_test_009", S.junior, null, "media.upload_signed", "background", "bg_test_nebula", "low", { purpose: "background" }, daysAgo(6)],
    ["aud_test_010", S.owner, null, "settings.updated", "staff", S.owner, "low", {}, daysAgo(4)],
  ].map(([id, actorId, impersonatedId, action, entityType, entityId, severity, metadata, createdAt]) => ({
    _id: id,
    actorId,
    impersonatedId,
    action,
    entityType,
    entityId,
    severity,
    metadata,
    ip: "203.0.113.60",
    createdAt,
  }));

  const staffActivity = [
    ["act_test_001", S.junior, "account_created", "Account created and welcomed to the team.", "staff", daysAgo(90)],
    ["act_test_002", S.mod, "rank_change", "Promoted to Moderator.", "staff", daysAgo(80)],
    ["act_test_003", S.senior, "training", "Completed module: Moderation Basics.", "staff", daysAgo(30)],
    ["act_test_004", S.admin, "evaluation", "Completed evaluation for Test Mod.", "staff", daysAgo(25)],
    ["act_test_005", S.owner, "commendation", "Commended Test Senior Mod for incident handling.", "staff", daysAgo(15)],
    ["act_test_006", S.suspended, "status_change", "Status changed to suspended (TEST DATA).", "staff", daysAgo(7)],
    ["act_test_007", S.member, "request", "Submitted a request: Weekend leave.", "staff", daysAgo(5)],
    ["act_test_008", S.mod, "warning", "Received a verbal warning (TEST DATA).", "private", daysAgo(18)],
  ].map(([id, staffId, kind, message, visibility, createdAt]) => ({
    _id: id,
    staffId,
    kind,
    message,
    href: null,
    visibility,
    actorId: S.admin,
    createdAt,
  }));

  const staffRecords = [
    {
      _id: "rec_test_001",
      staffId: S.mod,
      type: "verbal_warning",
      visibility: "private",
      severity: "low",
      title: "TEST DATA: verbal warning — slow report turnaround",
      body: "Fictional warning record created by the test seeder. No real person involved.",
      linkedRecordId: null,
      archivedAt: null,
      createdAt: daysAgo(18),
      updatedAt: daysAgo(18),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "rec_test_002",
      staffId: S.suspended,
      type: "formal_warning",
      visibility: "private",
      severity: "moderate",
      title: "TEST DATA: formal warning preceding suspension",
      body: "Fictional escalation record for exercising the records UI and permissions.",
      linkedRecordId: null,
      archivedAt: null,
      createdAt: daysAgo(14),
      updatedAt: daysAgo(14),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "rec_test_003",
      staffId: S.senior,
      type: "commendation",
      visibility: "staff",
      severity: "low",
      title: "TEST DATA: commendation — incident handled cleanly",
      body: "Fictional positive record for the staff feed.",
      linkedRecordId: null,
      archivedAt: null,
      createdAt: daysAgo(15),
      updatedAt: daysAgo(15),
      createdBy: S.owner,
      updatedBy: S.owner,
    },
    {
      _id: "rec_test_004",
      staffId: S.member,
      type: "note",
      visibility: "private",
      severity: "low",
      title: "TEST DATA: coaching note",
      body: "Fictional coaching note tied to the monitoring standing on this account.",
      linkedRecordId: null,
      archivedAt: null,
      createdAt: daysAgo(40),
      updatedAt: daysAgo(40),
      createdBy: S.senior,
      updatedBy: S.senior,
    },
  ];

  const staffHistory = [
    ["hist_test_001", S.mod, "rank", null, "junior_mod", "Joined as junior moderator.", daysAgo(200)],
    ["hist_test_002", S.mod, "rank", "junior_mod", "moderator", "Promoted after trial period.", daysAgo(80)],
    ["hist_test_003", S.senior, "rank", "moderator", "senior_mod", "Promoted to senior moderator.", daysAgo(120)],
    ["hist_test_004", S.admin, "rank", "senior_mod", "admin", "Promoted to admin.", daysAgo(150)],
    ["hist_test_005", S.suspended, "status", "active", "suspended", "TEST DATA: suspension issued.", daysAgo(7)],
    ["hist_test_006", S.terminated, "status", "active", "terminated", "TEST DATA: account terminated.", daysAgo(45)],
    ["hist_test_007", S.archived, "archive", "active", "archived", "TEST DATA: staff record archived.", daysAgo(60)],
  ].map(([id, staffId, kind, fromValue, toValue, reason, occurredAt]) => ({
    _id: id,
    staffId,
    kind,
    fromValue,
    toValue,
    reason,
    occurredAt,
    archivedAt: null,
    createdAt: occurredAt,
    createdBy: S.admin,
    updatedBy: S.admin,
  }));

  const evaluationTemplates = [
    {
      _id: "evt_test_monthly",
      name: "Monthly Performance Review",
      description: "TEST DATA: standard monthly staff review template.",
      criteria: [
        { key: "activity", label: "Activity", weight: 30 },
        { key: "quality", label: "Moderation quality", weight: 40 },
        { key: "teamwork", label: "Teamwork", weight: 30 },
      ],
      archivedAt: null,
      createdAt: daysAgo(200),
      updatedAt: daysAgo(200),
    },
    {
      _id: "evt_test_probation",
      name: "Probation Check-in",
      description: "TEST DATA: check-in template used during probation periods.",
      criteria: [
        { key: "growth", label: "Growth", weight: 50 },
        { key: "conduct", label: "Conduct", weight: 50 },
      ],
      archivedAt: null,
      createdAt: daysAgo(180),
      updatedAt: daysAgo(180),
    },
  ];

  const evaluations = [
    {
      _id: "eval_test_001",
      staffId: S.mod,
      templateId: "evt_test_monthly",
      period: "2026-08",
      status: "completed",
      score: 82,
      scores: { activity: 24, quality: 33, teamwork: 25 },
      summary: "TEST DATA: steady month, faster report turnaround expected next cycle.",
      completedAt: daysAgo(25),
      archivedAt: null,
      createdAt: daysAgo(28),
      updatedAt: daysAgo(25),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "eval_test_002",
      staffId: S.junior,
      templateId: "evt_test_probation",
      period: "2026-09",
      status: "completed",
      score: 91,
      scores: { growth: 46, conduct: 45 },
      summary: "TEST DATA: strong probation month; ready for more complex tickets.",
      completedAt: daysAgo(10),
      archivedAt: null,
      createdAt: daysAgo(13),
      updatedAt: daysAgo(10),
      createdBy: S.senior,
      updatedBy: S.senior,
    },
    {
      _id: "eval_test_003",
      staffId: S.member,
      templateId: "evt_test_monthly",
      period: "2026-09",
      status: "draft",
      score: null,
      scores: { activity: 18, quality: 24, teamwork: 20 },
      summary: "TEST DATA: draft in progress while standing is under monitoring.",
      completedAt: null,
      archivedAt: null,
      createdAt: daysAgo(3),
      updatedAt: daysAgo(3),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
  ];

  const evaluationSchedules = [
    [S.mod, 30, 25, S.admin],
    [S.junior, 30, 10, S.senior],
    [S.member, 30, null, S.admin],
    [S.senior, 90, 40, S.admin],
    [S.admin, 90, 20, S.owner],
  ].map(([staffId, cadenceDays, lastCompletedDaysAgo, assigneeId]) => ({
    _id: `evs_test_${staffId.slice("staff_test_".length)}`,
    staffId,
    cadenceDays,
    nextDueAt: daysFromNow(cadenceDays - (lastCompletedDaysAgo ?? 0)),
    lastCompletedAt: lastCompletedDaysAgo === null ? null : daysAgo(lastCompletedDaysAgo),
    assigneeId,
    archivedAt: null,
    createdAt: daysAgo(100),
    updatedAt: daysAgo(20),
    createdBy: S.admin,
    updatedBy: S.admin,
  }));

  const trainingModules = [
    {
      _id: "trn_test_onboarding",
      slug: "onboarding-101",
      title: "Onboarding 101",
      summary: "TEST DATA: how the portal and staff structure work.",
      body: "Fictional onboarding content. Covers ranks, the portal, and reporting lines.",
      category: "onboarding",
      required: true,
      minutes: 20,
      orderIndex: 1,
      archivedAt: null,
      createdAt: daysAgo(150),
      updatedAt: daysAgo(150),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "trn_test_moderation",
      slug: "moderation-basics",
      title: "Moderation Basics",
      summary: "TEST DATA: core moderation workflows and escalation paths.",
      body: "Fictional moderation curriculum: warnings ladder, evidence, escalation.",
      category: "moderation",
      required: true,
      minutes: 35,
      orderIndex: 2,
      archivedAt: null,
      createdAt: daysAgo(140),
      updatedAt: daysAgo(140),
      createdBy: S.senior,
      updatedBy: S.senior,
    },
    {
      _id: "trn_test_comms",
      slug: "communication-skills",
      title: "Communication Skills",
      summary: "TEST DATA: de-escalation and clear staff communication.",
      body: "Fictional soft-skills module with practice scenarios.",
      category: "soft-skills",
      required: false,
      minutes: 25,
      orderIndex: 3,
      archivedAt: null,
      createdAt: daysAgo(120),
      updatedAt: daysAgo(120),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "trn_test_tools",
      slug: "portal-tools",
      title: "Portal Tools Walkthrough",
      summary: "TEST DATA: tour of documents, records, and evaluations tooling.",
      body: "Fictional product walkthrough module.",
      category: "tools",
      required: false,
      minutes: 15,
      orderIndex: 4,
      archivedAt: null,
      createdAt: daysAgo(110),
      updatedAt: daysAgo(110),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
  ];

  const trainingAssignments = [
    ["asg_test_001", S.junior, "trn_test_onboarding", "completed", 20, 15],
    ["asg_test_002", S.junior, "trn_test_moderation", "completed", 5, 5],
    ["asg_test_003", S.mod, "trn_test_moderation", "in_progress", 8, null],
    ["asg_test_004", S.mod, "trn_test_comms", "assigned", 14, null],
    ["asg_test_005", S.member, "trn_test_onboarding", "completed", 30, 28],
    ["asg_test_006", S.member, "trn_test_tools", "in_progress", 12, null],
    ["asg_test_007", S.senior, "trn_test_comms", "completed", 40, 38],
    ["asg_test_008", S.admin, "trn_test_tools", "assigned", 20, null],
  ].map(([id, staffId, moduleId, status, dueInDays, completedDaysAgo]) => ({
    _id: id,
    staffId,
    moduleId,
    status,
    dueAt: daysFromNow(dueInDays),
    completedAt: completedDaysAgo === null ? null : daysAgo(completedDaysAgo),
    createdAt: daysAgo(45),
    updatedAt: daysAgo(5),
    createdBy: S.admin,
    updatedBy: S.admin,
  }));

  const documents = [
    {
      _id: "doc_test_handbook",
      slug: "staff-handbook",
      aliases: ["handbook"],
      title: "Staff Handbook",
      summary: "TEST DATA: the one document every new staffer should read.",
      body: "# Staff Handbook\n\nFictional handbook content for the Pride Haven test portal.\n\n## Ranks\nOwner → Admin → Senior Mod → Mod → Junior Mod.",
      category: "handbook",
      status: "published",
      version: 3,
      orderIndex: 1,
      authorId: S.admin,
      publishedAt: daysAgo(12),
      archivedAt: null,
      createdAt: daysAgo(160),
      updatedAt: daysAgo(12),
      createdBy: S.admin,
      updatedBy: S.senior,
    },
    {
      _id: "doc_test_modproc",
      slug: "moderation-procedures",
      aliases: ["mod-procedures"],
      title: "Moderation Procedures",
      summary: "TEST DATA: warnings ladder, evidence handling, escalation.",
      body: "# Moderation Procedures\n\nFictional procedures document for exercising draft/publish flows.",
      category: "moderation",
      status: "published",
      version: 2,
      orderIndex: 2,
      authorId: S.senior,
      publishedAt: daysAgo(35),
      archivedAt: null,
      createdAt: daysAgo(90),
      updatedAt: daysAgo(35),
      createdBy: S.senior,
      updatedBy: S.senior,
    },
    {
      _id: "doc_test_guidelines",
      slug: "punishment-guidelines",
      aliases: [],
      title: "Punishment Guidelines",
      summary: "TEST DATA: reference table for sanction ranges.",
      body: "# Punishment Guidelines\n\nFictional guideline tables (TEST DATA).",
      category: "guidelines",
      status: "published",
      version: 1,
      orderIndex: 3,
      authorId: S.admin,
      publishedAt: daysAgo(70),
      archivedAt: null,
      createdAt: daysAgo(70),
      updatedAt: daysAgo(70),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "doc_test_draft",
      slug: "welcome-draft",
      aliases: [],
      title: "Welcome Draft (WIP)",
      summary: "TEST DATA: unfinished draft to exercise draft visibility rules.",
      body: "# Welcome\n\nDraft content — only visible to editors and draft viewers.",
      category: "handbook",
      status: "draft",
      version: 1,
      orderIndex: 4,
      authorId: S.mod,
      publishedAt: null,
      archivedAt: null,
      createdAt: daysAgo(8),
      updatedAt: daysAgo(8),
      createdBy: S.mod,
      updatedBy: S.mod,
    },
  ];

  const documentRevisions = [
    ["drev_test_001", "doc_test_handbook", 1, "# Staff Handbook\n\nv1 body (TEST DATA).", "Initial revision", daysAgo(160), S.admin],
    ["drev_test_002", "doc_test_handbook", 2, "# Staff Handbook\n\nv2 body (TEST DATA).", "Added rank ladder", daysAgo(80), S.admin],
    ["drev_test_003", "doc_test_handbook", 3, documents[0].body, "Refreshed for 2026", daysAgo(12), S.senior],
    ["drev_test_004", "doc_test_modproc", 1, "# Moderation Procedures\n\nv1 body (TEST DATA).", "Initial revision", daysAgo(90), S.senior],
    ["drev_test_005", "doc_test_modproc", 2, documents[1].body, "Clarified escalation", daysAgo(35), S.senior],
    ["drev_test_006", "doc_test_guidelines", 1, documents[2].body, "Initial revision", daysAgo(70), S.admin],
    ["drev_test_007", "doc_test_draft", 1, documents[3].body, "Initial revision", daysAgo(8), S.mod],
  ].map(([id, documentId, version, body, note, createdAt, createdBy]) => ({
    _id: id,
    documentId,
    version,
    title: documents.find((d) => d._id === documentId)?.title ?? "revision",
    body,
    summary: "",
    note,
    createdAt,
    createdBy,
  }));

  const documentCollaborators = [
    {
      _id: "dcol_test_001",
      documentId: "doc_test_handbook",
      staffId: S.senior,
      role: "editor",
      createdAt: daysAgo(75),
      createdBy: S.admin,
    },
    {
      _id: "dcol_test_002",
      documentId: "doc_test_draft",
      staffId: S.junior,
      role: "viewer",
      createdAt: daysAgo(6),
      createdBy: S.mod,
    },
    {
      _id: "dcol_test_003",
      documentId: "doc_test_modproc",
      staffId: S.mod,
      role: "editor",
      createdAt: daysAgo(50),
      createdBy: S.senior,
    },
  ];

  const documentBookmarks = [
    { _id: "dbmk_test_001", documentId: "doc_test_handbook", staffId: S.junior, createdAt: daysAgo(20) },
    { _id: "dbmk_test_002", documentId: "doc_test_modproc", staffId: S.mod, createdAt: daysAgo(18) },
    { _id: "dbmk_test_003", documentId: "doc_test_guidelines", staffId: S.member, createdAt: daysAgo(9) },
  ];

  const teams = [
    {
      _id: "team_test_moderation",
      slug: "moderation",
      name: "Moderation Team",
      description: "TEST DATA: handles day-to-day moderation and escalations.",
      color: "#e0578a",
      leadId: S.senior,
      archivedAt: null,
      createdAt: daysAgo(150),
      updatedAt: daysAgo(30),
      createdBy: S.owner,
      updatedBy: S.owner,
    },
    {
      _id: "team_test_events",
      slug: "events",
      name: "Events Team",
      description: "TEST DATA: plans community events and the calendar.",
      color: "#7c5cff",
      leadId: S.admin,
      archivedAt: null,
      createdAt: daysAgo(140),
      updatedAt: daysAgo(30),
      createdBy: S.owner,
      updatedBy: S.owner,
    },
  ];

  const teamMembers = [
    ["tm_test_001", "team_test_moderation", S.senior, "lead"],
    ["tm_test_002", "team_test_moderation", S.mod, "member"],
    ["tm_test_003", "team_test_moderation", S.junior, "member"],
    ["tm_test_004", "team_test_events", S.admin, "lead"],
    ["tm_test_005", "team_test_events", S.member, "member"],
    ["tm_test_006", "team_test_events", S.mod, "member"],
  ].map(([id, teamId, staffId, role]) => ({
    _id: id,
    teamId,
    staffId,
    role,
    createdAt: daysAgo(100),
    createdBy: S.admin,
  }));

  const teamBulletins = [
    {
      _id: "tbul_test_001",
      teamId: "team_test_moderation",
      title: "TEST DATA: shift swap thread",
      body: "Use this pinned bulletin to arrange shift swaps this week.",
      pinned: true,
      archivedAt: null,
      createdAt: daysAgo(9),
      updatedAt: daysAgo(9),
      createdBy: S.senior,
      updatedBy: S.senior,
    },
    {
      _id: "tbul_test_002",
      teamId: "team_test_moderation",
      title: "TEST DATA: escalation reminders",
      body: "Reminder: log every escalation in staff records.",
      pinned: false,
      archivedAt: null,
      createdAt: daysAgo(21),
      updatedAt: daysAgo(21),
      createdBy: S.senior,
      updatedBy: S.senior,
    },
    {
      _id: "tbul_test_003",
      teamId: "team_test_events",
      title: "TEST DATA: autumn event lineup",
      body: "Draft lineup for the autumn events — feedback welcome.",
      pinned: true,
      archivedAt: null,
      createdAt: daysAgo(6),
      updatedAt: daysAgo(6),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
  ];

  const commendations = [
    ["cmd_test_001", S.senior, "team_test_moderation", "TEST DATA: handled a difficult incident calmly and fairly.", daysAgo(15)],
    ["cmd_test_002", S.mod, "team_test_moderation", "TEST DATA: two weeks of clean, fast ticket handling.", daysAgo(11)],
    ["cmd_test_003", S.junior, null, "TEST DATA: finished all training ahead of schedule.", daysAgo(8)],
    ["cmd_test_004", S.member, "team_test_events", "TEST DATA: organised the event calendar beautifully.", daysAgo(4)],
  ].map(([id, staffId, teamId, message, createdAt]) => ({
    _id: id,
    staffId,
    teamId,
    message,
    archivedAt: null,
    createdAt,
    createdBy: S.owner,
  }));

  const announcements = [
    {
      _id: "ann_test_001",
      title: "TEST DATA: Welcome to the Pride Haven test portal",
      body: "This announcement is fictional seed data created by scripts/seed-test-data.mjs.",
      status: "published",
      pinned: true,
      audience: "everyone",
      publishedAt: daysAgo(3),
      archivedAt: null,
      createdAt: daysAgo(3),
      updatedAt: daysAgo(3),
      createdBy: S.owner,
      updatedBy: S.owner,
    },
    {
      _id: "ann_test_002",
      title: "TEST DATA: Evaluation week is coming up",
      body: "Evaluations open next week. Schedules are already in the portal.",
      status: "published",
      pinned: false,
      audience: "staff",
      publishedAt: daysAgo(1),
      archivedAt: null,
      createdAt: daysAgo(1),
      updatedAt: daysAgo(1),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "ann_test_003",
      title: "TEST DATA: draft announcement (not published)",
      body: "Draft copy for the upcoming policy refresh.",
      status: "draft",
      pinned: false,
      audience: "staff",
      publishedAt: null,
      archivedAt: null,
      createdAt: daysAgo(2),
      updatedAt: daysAgo(2),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "ann_test_004",
      title: "TEST DATA: archived announcement",
      body: "Old announcement kept for history.",
      status: "archived",
      pinned: false,
      audience: "staff",
      publishedAt: daysAgo(60),
      archivedAt: daysAgo(30),
      createdAt: daysAgo(60),
      updatedAt: daysAgo(30),
      createdBy: S.owner,
      updatedBy: S.owner,
    },
  ];

  const announcementReads = [
    ["aread_test_001", "ann_test_001", S.admin, daysAgo(3)],
    ["aread_test_002", "ann_test_001", S.mod, daysAgo(2)],
    ["aread_test_003", "ann_test_002", S.senior, daysAgo(1)],
  ].map(([id, announcementId, staffId, readAt]) => ({
    _id: id,
    announcementId,
    staffId,
    readAt,
  }));

  const requests = [
    {
      _id: "req_test_001",
      staffId: S.member,
      type: "leave",
      title: "TEST DATA: weekend leave request",
      body: "Requesting two weekends off in October (fictional).",
      status: "open",
      resolutionNote: null,
      resolvedBy: null,
      resolvedAt: null,
      archivedAt: null,
      createdAt: daysAgo(5),
      updatedAt: daysAgo(5),
      createdBy: S.member,
      updatedBy: S.member,
    },
    {
      _id: "req_test_002",
      staffId: S.junior,
      type: "access",
      title: "TEST DATA: access to event drafts",
      body: "Read access to the events team drafts would help my shifts.",
      status: "in_review",
      resolutionNote: null,
      resolvedBy: null,
      resolvedAt: null,
      archivedAt: null,
      createdAt: daysAgo(9),
      updatedAt: daysAgo(4),
      createdBy: S.junior,
      updatedBy: S.admin,
    },
    {
      _id: "req_test_003",
      staffId: S.mod,
      type: "resource",
      title: "TEST DATA: second monitor budget",
      body: "Requesting a monitor from the staff budget.",
      status: "approved",
      resolutionNote: "Approved — order placed (TEST DATA).",
      resolvedBy: S.admin,
      resolvedAt: daysAgo(2),
      archivedAt: null,
      createdAt: daysAgo(16),
      updatedAt: daysAgo(2),
      createdBy: S.mod,
      updatedBy: S.admin,
    },
    {
      _id: "req_test_004",
      staffId: S.mod,
      type: "general",
      title: "TEST DATA: denied request example",
      body: "Example of a denied request for the UI states.",
      status: "denied",
      resolutionNote: "Denied this cycle — revisit next quarter (TEST DATA).",
      resolvedBy: S.admin,
      resolvedAt: daysAgo(7),
      archivedAt: null,
      createdAt: daysAgo(20),
      updatedAt: daysAgo(7),
      createdBy: S.mod,
      updatedBy: S.admin,
    },
  ];

  const suggestions = [
    {
      _id: "sug_test_001",
      staffId: S.junior,
      title: "TEST DATA: dark mode accent picker",
      body: "Let staff pick an accent colour for the portal theme.",
      status: "planned",
      statusNote: "Slotted for next sprint (TEST DATA).",
      archivedAt: null,
      createdAt: daysAgo(30),
      updatedAt: daysAgo(10),
      createdBy: S.junior,
      updatedBy: S.admin,
    },
    {
      _id: "sug_test_002",
      staffId: S.member,
      title: "TEST DATA: birthday widget on the dashboard",
      body: "Show upcoming staff birthdays on the dashboard.",
      status: "implemented",
      statusNote: "Shipped in v1.1.0 (TEST DATA).",
      archivedAt: null,
      createdAt: daysAgo(55),
      updatedAt: daysAgo(12),
      createdBy: S.member,
      updatedBy: S.owner,
    },
    {
      _id: "sug_test_003",
      staffId: S.mod,
      title: "TEST DATA: export records as CSV",
      body: "CSV export for staff records would save time.",
      status: "open",
      statusNote: null,
      archivedAt: null,
      createdAt: daysAgo(7),
      updatedAt: daysAgo(7),
      createdBy: S.mod,
      updatedBy: S.mod,
    },
    {
      _id: "sug_test_004",
      staffId: S.senior,
      title: "TEST DATA: replace weekly reports with auto summaries",
      body: "Auto-generate the weekly report from activity data.",
      status: "declined",
      statusNote: "We want the human write-up for now (TEST DATA).",
      archivedAt: null,
      createdAt: daysAgo(45),
      updatedAt: daysAgo(40),
      createdBy: S.senior,
      updatedBy: S.owner,
    },
  ];

  const suggestionVotes = [
    ["vote_test_001", "sug_test_001", S.mod, 1],
    ["vote_test_002", "sug_test_001", S.member, 1],
    ["vote_test_003", "sug_test_002", S.junior, 1],
    ["vote_test_004", "sug_test_003", S.senior, 1],
    ["vote_test_005", "sug_test_003", S.junior, 1],
    ["vote_test_006", "sug_test_004", S.admin, -1],
  ].map(([id, suggestionId, staffId, value]) => ({
    _id: id,
    suggestionId,
    staffId,
    value,
    createdAt: daysAgo(6),
  }));

  const calendarEvents = [
    {
      _id: "cal_test_001",
      title: "TEST DATA: All-hands staff meeting",
      description: "Monthly staff meeting (fictional).",
      kind: "meeting",
      startsAt: daysFromNow(3),
      endsAt: daysFromNow(3),
      allDay: false,
      location: "Discord — Stage",
      teamId: null,
      archivedAt: null,
      createdAt: daysAgo(10),
      updatedAt: daysAgo(10),
      createdBy: S.owner,
      updatedBy: S.owner,
    },
    {
      _id: "cal_test_002",
      title: "TEST DATA: Evaluation week",
      description: "Evaluations due for all scheduled staff.",
      kind: "evaluation",
      startsAt: daysFromNow(7),
      endsAt: daysFromNow(11),
      allDay: true,
      location: null,
      teamId: null,
      archivedAt: null,
      createdAt: daysAgo(8),
      updatedAt: daysAgo(8),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "cal_test_003",
      title: "TEST DATA: Moderation workshop",
      title2: undefined,
      description: "Workshop run by the moderation team.",
      kind: "training",
      startsAt: daysFromNow(14),
      endsAt: daysFromNow(14),
      allDay: false,
      location: "Discord — Voice 2",
      teamId: "team_test_moderation",
      archivedAt: null,
      createdAt: daysAgo(5),
      updatedAt: daysAgo(5),
      createdBy: S.senior,
      updatedBy: S.senior,
    },
    {
      _id: "cal_test_004",
      title: "TEST DATA: Community game night",
      description: "Open community event.",
      kind: "event",
      startsAt: daysFromNow(21),
      endsAt: daysFromNow(21),
      allDay: false,
      location: "Discord — Stage",
      teamId: "team_test_events",
      archivedAt: null,
      createdAt: daysAgo(4),
      updatedAt: daysAgo(4),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "cal_test_005",
      title: "TEST DATA: past event (retrospective)",
      description: "Already happened — good for 'recent events' UI states.",
      kind: "event",
      startsAt: daysAgo(12),
      endsAt: daysAgo(12),
      allDay: false,
      location: "Discord — Stage",
      teamId: "team_test_events",
      archivedAt: null,
      createdAt: daysAgo(30),
      updatedAt: daysAgo(12),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
  ];

  const notifications = [
    ["ntf_test_001", S.mod, "evaluation", "Evaluation completed", "Your August review is ready to read.", "/evaluations", daysAgo(25), daysAgo(24)],
    ["ntf_test_002", S.mod, "training_assigned", "New training assigned", "Communication Skills is due in two weeks.", "/training", daysAgo(5), null],
    ["ntf_test_003", S.junior, "commendation", "You were commended", "Test Owner commended your training pace.", "/profile", daysAgo(8), daysAgo(8)],
    ["ntf_test_004", S.junior, "announcement", "New announcement", "Evaluation week is coming up.", "/announcements", daysAgo(1), null],
    ["ntf_test_005", S.member, "request", "Request approved", "Your resource request was approved.", "/requests", daysAgo(2), null],
    ["ntf_test_006", S.senior, "announcement", "New announcement", "Welcome to the Pride Haven test portal.", "/announcements", daysAgo(3), daysAgo(3)],
    ["ntf_test_007", S.admin, "status", "Staff status changed", "Test Suspended Account is now suspended.", "/staff", daysAgo(7), daysAgo(7)],
    ["ntf_test_008", S.owner, "mention", "Mentioned in a bulletin", "You were mentioned in Events Team bulletins.", "/teams", daysAgo(4), null],
  ].map(([id, staffId, kind, title, body, href, createdAt, readDays]) => ({
    _id: id,
    staffId,
    kind,
    title,
    body,
    href,
    readAt: readDays === null ? null : daysAgo(readDays),
    createdAt,
  }));

  const changelogs = [
    {
      _id: "chg_test_110",
      version: "1.1.0",
      title: "TEST DATA: birthdays, votes, and polish",
      body: "Fictional release notes exercising the changelog UI.",
      entries: [
        { type: "added", text: "Upcoming birthdays panel on the dashboard." },
        { type: "added", text: "Suggestion voting." },
        { type: "fixed", text: "Read-only impersonation now blocks every mutation." },
      ],
      releasedAt: daysAgo(12),
      archivedAt: null,
      createdAt: daysAgo(12),
      updatedAt: daysAgo(12),
      createdBy: S.owner,
      updatedBy: S.owner,
    },
    {
      _id: "chg_test_100",
      version: "1.0.0",
      title: "TEST DATA: initial portal release",
      body: "Fictional launch notes.",
      entries: [
        { type: "added", text: "Staff profiles, documents, records, evaluations." },
        { type: "added", text: "Discord OAuth sign-in." },
      ],
      releasedAt: daysAgo(60),
      archivedAt: null,
      createdAt: daysAgo(60),
      updatedAt: daysAgo(60),
      createdBy: S.owner,
      updatedBy: S.owner,
    },
  ];

  const applications = [
    {
      _id: "app_test_modapp",
      slug: "moderator-application",
      title: "Moderator Application",
      description: "TEST DATA: public application form for new moderators.",
      status: "open",
      form: [
        { key: "why", label: "Why do you want to join the team?", type: "textarea", required: true },
        { key: "experience", label: "Relevant experience", type: "textarea", required: true },
        { key: "availability", label: "Weekly availability (hours)", type: "text", required: true },
        { key: "discord", label: "Discord username", type: "text", required: true },
      ],
      privacy: { storeIp: true, retentionDays: 90, note: "TEST DATA privacy policy." },
      archivedAt: null,
      createdAt: daysAgo(70),
      updatedAt: daysAgo(20),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "app_test_eventapp",
      slug: "events-helper-application",
      title: "Events Helper Application",
      description: "TEST DATA: closed application form from last season.",
      status: "closed",
      form: [
        { key: "why", label: "Why events?", type: "textarea", required: true },
        { key: "ideas", label: "Event ideas", type: "textarea", required: false },
      ],
      privacy: { storeIp: false, retentionDays: 30, note: "TEST DATA privacy policy." },
      archivedAt: null,
      createdAt: daysAgo(120),
      updatedAt: daysAgo(90),
      createdBy: S.owner,
      updatedBy: S.owner,
    },
  ];

  const formSnapshot = applications[0].form;
  const applicationSubmissions = [
    {
      _id: "subm_test_001",
      applicationId: "app_test_modapp",
      staffId: null,
      applicantName: "Testy McTestface",
      applicantContact: "testy.mc@example.invalid",
      answers: {
        why: "Because this is fictional test data.",
        experience: "Moderated a fictional community for 2 years.",
        availability: "12",
        discord: "testy_mctest_fake",
      },
      formSnapshot,
      status: "submitted",
      reviewNote: null,
      reviewedBy: null,
      reviewedAt: null,
      ip: "203.0.113.70",
      createdAt: daysAgo(2),
      updatedAt: daysAgo(2),
    },
    {
      _id: "subm_test_002",
      applicationId: "app_test_modapp",
      staffId: null,
      applicantName: "Sample Applicantson",
      applicantContact: "sample.applicant@example.invalid",
      answers: {
        why: "TEST DATA application in review.",
        experience: "Helped run fictional events.",
        availability: "8",
        discord: "sample_applicant_fake",
      },
      formSnapshot,
      status: "reviewing",
      reviewNote: "Interview scheduled (TEST DATA).",
      reviewedBy: S.admin,
      reviewedAt: daysAgo(1),
      ip: "203.0.113.71",
      createdAt: daysAgo(6),
      updatedAt: daysAgo(1),
    },
    {
      _id: "subm_test_003",
      applicationId: "app_test_eventapp",
      staffId: S.member,
      applicantName: "Test Regular Member",
      applicantContact: "member@test.pridehaven.invalid",
      answers: { why: "TEST DATA accepted submission.", ideas: "Game nights, art jams." },
      formSnapshot: applications[1].form,
      status: "accepted",
      reviewNote: "Accepted last season (TEST DATA).",
      reviewedBy: S.owner,
      reviewedAt: daysAgo(85),
      ip: "203.0.113.72",
      createdAt: daysAgo(100),
      updatedAt: daysAgo(85),
    },
  ];

  const profileLinks = [
    ["lnk_test_001", S.owner, "Community site", "https://example.invalid/pridehaven-test", 1],
    ["lnk_test_002", S.owner, "Modding profile", "https://example.invalid/test-owner", 2],
    ["lnk_test_003", S.senior, "Portfolio", "https://example.invalid/test-senior", 1],
    ["lnk_test_004", S.mod, "Steam", "https://example.invalid/test-mod", 1],
  ].map(([id, staffId, label, url, orderIndex]) => ({
    _id: id,
    staffId,
    label,
    url,
    orderIndex,
    createdAt: daysAgo(50),
    updatedAt: daysAgo(50),
  }));

  const backgrounds = [
    {
      _id: "bg_test_nebula",
      name: "Test Nebula",
      url: "https://res.cloudinary.com/demo/image/upload/v1/pridehaven-test/background-nebula.png",
      publicId: "pridehaven-test/background-nebula",
      kind: "background",
      ownerId: S.owner,
      shared: true,
      archivedAt: null,
      createdAt: daysAgo(26),
      updatedAt: daysAgo(26),
      createdBy: S.owner,
      updatedBy: S.owner,
    },
    {
      _id: "bg_test_sunset",
      name: "Test Sunset",
      url: "https://res.cloudinary.com/demo/image/upload/v1/pridehaven-test/background-sunset.png",
      publicId: "pridehaven-test/background-sunset",
      kind: "background",
      ownerId: S.admin,
      shared: true,
      archivedAt: null,
      createdAt: daysAgo(22),
      updatedAt: daysAgo(22),
      createdBy: S.admin,
      updatedBy: S.admin,
    },
    {
      _id: "bg_test_avatarpack",
      name: "Test Avatar Pack",
      url: "https://res.cloudinary.com/demo/image/upload/v1/pridehaven-test/avatar-pack.png",
      publicId: "pridehaven-test/avatar-pack",
      kind: "avatar",
      ownerId: S.junior,
      shared: false,
      archivedAt: null,
      createdAt: daysAgo(6),
      updatedAt: daysAgo(6),
      createdBy: S.junior,
      updatedBy: S.junior,
    },
  ];

  return {
    staffAccounts,
    staffSessions,
    loginEvents,
    rateLimitHits,
    permissionOverrides,
    auditLogs,
    staffActivity,
    staffRecords,
    staffHistory,
    evaluationTemplates,
    evaluations,
    evaluationSchedules,
    trainingModules,
    trainingAssignments,
    documents,
    documentRevisions,
    documentCollaborators,
    documentBookmarks,
    teams,
    teamMembers,
    teamBulletins,
    commendations,
    announcements,
    announcementReads,
    requests,
    suggestions,
    suggestionVotes,
    calendarEvents,
    notifications,
    changelogs,
    applications,
    applicationSubmissions,
    profileLinks,
    backgrounds,
  };
}

/* --------------------------------- main ------------------------------ */

const passwordHash = await hashPassword(TEST_PASSWORD);
const fixtures = buildFixtures(passwordHash);

// Dry-run validation above never opens a connection. Actual test I/O must
// stay on a single loopback node, even if a remote DB name contains "test".
if (parsedUrl.protocol !== 'mongodb:' || !['127.0.0.1','[::1]'].includes(parsedUrl.hostname)) refuse('Only a disposable loopback MongoDB instance is permitted.');
const client = new MongoClient(TEST_URI, { directConnection: true,
  maxPoolSize: 10,
  serverSelectionTimeoutMS: 10_000,
});

try {
  await client.connect();

  // Re-verify the selected database BEFORE any write (defence in depth).
  const db = client.db(DB_NAME);
  if (!/test/i.test(db.databaseName)) {
    refuse(`Connected database "${db.databaseName}" does not contain "test" — aborting before any write.`);
  }
  console.log(`[seed-test-data] Connected. host=${HOST_LABEL} database=${db.databaseName}`);

  if ((process.env.SEED_RESET ?? "") === "1") {
    if (!/test/i.test(db.databaseName)) refuse("reset refused: database name lacks 'test'.");
    await db.dropDatabase();
    console.log(`[seed-test-data] Dropped test database "${db.databaseName}" (SEED_RESET=1).`);
  }

  // Indexes first so uniques protect the upserts below.
  const byCollection = new Map();
  for (const def of INDEXES) {
    const list = byCollection.get(def.collection) ?? [];
    list.push({ key: def.spec, ...def.options });
    byCollection.set(def.collection, list);
  }
  for (const [name, defs] of byCollection) {
    await db.collection(name).createIndexes(defs);
  }
  console.log(`[seed-test-data] Ensured indexes on ${byCollection.size} collections.`);

  const summary = [];
  for (const [name, docs] of Object.entries(fixtures)) {
    for (const doc of docs) {
      await db.collection(name).replaceOne({ _id: doc._id }, doc, { upsert: true });
    }
    summary.push([name, docs.length]);
  }

  console.log("\n[seed-test-data] Upserted fictional TEST fixtures:");
  let total = 0;
  for (const [name, count] of summary) {
    total += count;
    console.log(`  ${name.padEnd(24)} ${String(count).padStart(3)} documents`);
  }
  console.log(`  ${"TOTAL".padEnd(24)} ${String(total).padStart(3)} documents across ${summary.length} collections`);

  console.log("\n[seed-test-data] Fictional test accounts:");
  for (const a of fixtures.staffAccounts) {
    const state =
      a.archivedAt != null
        ? "archived"
        : a.status;
    console.log(`  ${a.username.padEnd(16)} ${a.rank.padEnd(12)} ${state}`);
  }
  console.log("\n[seed-test-data] These are fictional fixtures for pridehaven_test. Production was not touched.");
} catch (err) {
  console.error(`[seed-test-data] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await client.close();
}
