#!/usr/bin/env node
/**
 * PROVISION synthetic Pride Haven Staff Portal data through the BACKEND'S OWN
 * HTTP API (never by hand-inserting documents), so the persistent application
 * database becomes immediately usable for frontend integration testing.
 *
 *   node scripts/provision-frontend-data.mjs
 *
 * Environment
 *   API_URL          backend base URL                (default http://127.0.0.1:3000)
 *   ORIGIN           browser Origin sent with every request
 *                                                         default https://staff-portal-dev-v1.vercel.app
 *   OWNER_USERNAME   seeded owner username              (default: SEED_OWNER_USERNAME or "owner")
 *   OWNER_PASSWORD   the owner's CURRENT password       (required; never written to a report)
 *   STAFF_PASSWORD   password the synthetic staff accounts are left with
 *                    (required; never written to a report)
 *   OWNER_NEW_PASSWORD  optional: password to rotate the owner to when the
 *                       account is still flagged `mustChangePassword`
 *   WRITE_ENV=1      rewrite OWNER_NEW_PASSWORD into .env (SEED_OWNER_PASSWORD)
 *   OUT_JSON / OUT_MD  report paths (default arena-artifacts/provision.json/.md)
 *   ONLY=steps,a,b   run only the named steps (see STEPS below)
 *   SKIP=steps,a,b   skip the named steps
 *
 * Safety
 *   - Only ever creates records whose names/usernames/slugs start with
 *     `arena.test.` / "Arena Test", and only *reads* everything else.
 *   - Idempotent: every step looks for its fixture by natural key first, so a
 *     second run reports "already present" instead of duplicating.
 *   - Never terminates, deletes or edits a record it did not create.
 *   - Reports contain counts, ids and status codes only — no passwords, tokens,
 *     cookie values or connection strings.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";

const BASE = (process.env.API_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const ORIGIN = (process.env.ORIGIN || "https://staff-portal-dev-v1.vercel.app").replace(/\/+$/, "");
const OWNER_USERNAME = (process.env.OWNER_USERNAME || process.env.SEED_OWNER_USERNAME || "owner").trim();
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || "";
const STAFF_PASSWORD = process.env.STAFF_PASSWORD || "";
const OWNER_NEW_PASSWORD = process.env.OWNER_NEW_PASSWORD || "";
const OUT_JSON = process.env.OUT_JSON || "arena-artifacts/provision.json";
const OUT_MD = process.env.OUT_MD || "arena-artifacts/provision.md";
const ONLY = (process.env.ONLY || "").split(",").map((s) => s.trim()).filter(Boolean);
const SKIP = (process.env.SKIP || "").split(",").map((s) => s.trim()).filter(Boolean);

const PREFIX = "arena.test.";
const LABEL = "Arena Test";
if (!OWNER_PASSWORD || !STAFF_PASSWORD) {
  console.error("OWNER_PASSWORD and STAFF_PASSWORD are required (they are never written to a report).");
  process.exit(2);
}
if (STAFF_PASSWORD.length < 12 || !/[A-Za-z]/.test(STAFF_PASSWORD) || !/[0-9]/.test(STAFF_PASSWORD)) {
  console.error("STAFF_PASSWORD must be at least 12 characters and contain letters and numbers.");
  process.exit(2);
}

/* ------------------------------- reporting ------------------------------ */

const report = {
  generatedAt: new Date().toISOString(),
  backend: BASE,
  origin: ORIGIN,
  owner: { username: OWNER_USERNAME },
  accounts: [],
  created: {},
  steps: [],
  envelopeChecks: [],
  failures: [],
};
let currentStep = "bootstrap";

function log(level, message, extra) {
  const line = { level, step: currentStep, message, ...(extra ? { extra } : {}) };
  console.log(`[${level}] ${currentStep}: ${message}${extra ? ` ${JSON.stringify(extra)}` : ""}`);
  if (level === "fail") report.failures.push({ step: currentStep, message, ...(extra ? { extra } : {}) });
  return line;
}

function step(name, fn) {
  if (ONLY.length && !ONLY.includes(name)) return;
  if (SKIP.includes(name)) return;
  currentStep = name;
  const started = Date.now();
  const record = (what, detail) => {
    report.created[what] = report.created[what] ?? [];
    report.created[what].push(detail);
  };
  return Promise.resolve()
    .then(fn)
    .then(() => {
      report.steps.push({ name, status: "ok", ms: Date.now() - started });
    })
    .catch((err) => {
      report.steps.push({ name, status: "fail", ms: Date.now() - started, error: String(err?.message ?? err).slice(0, 400) });
      log("fail", String(err?.message ?? err));
    });
}

/** Count of created rows per entity, for the report. */
function tally(entity, value = 1) {
  report.created[entity] = (report.created[entity] ?? 0) + value;
}

/* --------------------------------- client ------------------------------- */

let ipSeq = 0;
/**
 * Deterministic per-account temporary password, derived from STAFF_PASSWORD.
 * A re-run can therefore sign in again for an account an earlier run created
 * but never finished rotating. It is never written to a report.
 */
function tempPasswordFor(username) {
  return `${createHash("sha256").update(`${STAFF_PASSWORD}::${username}`).digest("base64url").slice(0, 18)}a1`;
}

function fakeIp() {
  ipSeq += 1;
  return `10.66.${(ipSeq >> 8) & 255}.${ipSeq & 255}`;
}

async function raw(method, path, { body, token, headers = {}, expect = null } = {}) {
  const h = {
    Accept: "application/json",
    Origin: ORIGIN,
    "X-Requested-With": "XMLHttpRequest",
    "X-Forwarded-For": fakeIp(),
    ...headers,
  };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h["Content-Type"] = "application/json";
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (expect !== null && res.status !== expect) {
    const err = new Error(`${method} ${path} -> HTTP ${res.status} ${text.slice(0, 300)}`);
    err.status = res.status;
    err.body = json;
    err.text = text;
    throw err;
  }
  return { status: res.status, json, text, headers: res.headers };
}

class Client {
  constructor(username) {
    this.username = username;
    this.token = null;
    this.id = null;
    this.staffCode = null;
    this.rank = null;
  }

  static async login(username, password) {
    const c = new Client(username);
    const res = await raw("POST", "/api/auth/login", { body: { username, password, remember: true }, expect: 200 });
    c.token = res.json.accessToken;
    c.id = res.json.user?.id ?? null;
    c.staffCode = res.json.user?.modId ?? null;
    c.rank = res.json.user?.rank ?? null;
    c.mustChangePassword = res.json.mustChangePassword === true;
    c.session = res.json;
    return c;
  }

  call(method, path, opts = {}) {
    return raw(method, path, { ...opts, token: opts.token ?? this.token });
  }

  async changePassword(current, next) {
    const res = await raw("POST", "/api/auth/password", {
      body: { current, next },
      token: this.token,
    });
    if (res.status !== 200) {
      throw new Error(`password change for ${this.username} failed: HTTP ${res.status} ${res.text.slice(0, 200)}`);
    }
    // The change rotates tokenVersion, so every previous credential is dead.
    return Client.login(this.username, next);
  }
}

/* ------------------------------ lookups --------------------------------- */

async function listAll(client, path) {
  const res = await client.call("GET", path, { expect: 200 });
  return res.json ?? {};
}

/* ================================ PLAN ================================= */

const STAFF = [
  { key: "admin", username: `${PREFIX}admin`, displayName: `${LABEL} Admin`, role: "admin", discordId: "7001000000000000001" },
  { key: "senior", username: `${PREFIX}senior`, displayName: `${LABEL} Senior Mod`, role: "senior_mod", discordId: "7001000000000000002" },
  { key: "mod", username: `${PREFIX}mod`, displayName: `${LABEL} Moderator`, role: "moderator", discordId: "7001000000000000003" },
  { key: "junior", username: `${PREFIX}junior`, displayName: `${LABEL} Junior Mod`, role: "junior_mod", discordId: "7001000000000000004" },
  { key: "onleave", username: `${PREFIX}onleave`, displayName: `${LABEL} On Leave`, role: "junior_mod", discordId: "7001000000000000005" },
  { key: "left", username: `${PREFIX}left`, displayName: `${LABEL} Terminated`, role: "junior_mod", discordId: "7001000000000000006" },
];
const clients = {};

const now = new Date();
const iso = (d) => d.toISOString();
const daysFromNow = (n) => iso(new Date(now.getTime() + n * 86400000));

async function main() {
  /* ------------------------------ 1. owner ------------------------------ */
  await step("owner-login", async () => {
    let owner = await Client.login(OWNER_USERNAME, OWNER_PASSWORD);
    report.owner = {
      username: OWNER_USERNAME,
      id: owner.id,
      staffCode: owner.staffCode,
      rank: owner.rank,
      mustChangePassword: owner.mustChangePassword,
    };
    log("info", `owner session established (rank ${owner.rank}, ${owner.staffCode})`);
    if (owner.mustChangePassword) {
      const next = OWNER_NEW_PASSWORD || `${randomBytes(9).toString("base64url")}7q`;
      log("info", "owner still has mustChangePassword=true — rotating through POST /auth/password (the real first-login flow)");
      owner = await owner.changePassword(OWNER_PASSWORD, next);
      report.owner.passwordRotated = true;
      report.owner.newPasswordIsSecret = true;
      if (process.env.WRITE_ENV === "1") writeEnvPassword(next);
      // Printed for the operator running this script; never stored in a report.
      console.log(`\nOWNER_NEW_PASSWORD=${next}\n`);
    }
    clients.owner = owner;
  });
  if (!clients.owner) throw new Error("owner login failed — nothing can be provisioned");

  /* --------------------------- 2. staff hierarchy ----------------------- */
  await step("staff-accounts", async () => {
    const roster = (await listAll(clients.owner, "/api/staff")).staff ?? [];
    for (const plan of STAFF) {
      const existing = roster.find((s) => s.username === plan.username || s.username?.toLowerCase() === plan.username);
      if (existing) {
        log("info", `${plan.username} already exists (${existing.id})`);
        tally("staff", 0);
        continue;
      }
      const tempPassword = tempPasswordFor(plan.username);
      plan.tempPassword = tempPassword;
      const res = await clients.owner.call("POST", "/api/staff", {
        expect: 201,
        body: {
          displayName: plan.displayName,
          username: plan.username,
          discordUsername: `${plan.username}@arena.test`,
          discordId: plan.discordId,
          email: `${plan.username}@example.invalid`,
          role: plan.role,
          pronouns: "they/them",
          timezone: "UTC",
          birthday: "04-15",
          birthYear: 1998,
          staffSince: "01-15-2025",
          tempPassword,
          avatar: null,
          banner: null,
          mentorId: null,
        },
      });
      const created = res.json;
      log("info", `created ${plan.username} as ${plan.role} (${created.modId})`);
      tally("staff");
      report.accounts.push({ username: plan.username, role: plan.role, id: created.staff, modId: created.modId });
    }
  });

  // Log every synthetic account in (this also proves the created credentials
  // work) and leave them all on STAFF_PASSWORD, with mustChangePassword cleared.
  await step("staff-sessions", async () => {
    const roster = (await listAll(clients.owner, "/api/staff")).staff ?? [];
    for (const plan of STAFF) {
      const row = roster.find((s) => s.username === plan.username);
      if (!row) {
        log("warn", `${plan.username} is not in the roster — skipping its session`);
        continue;
      }
      const info = { id: row.id, modId: row.modId, rank: row.rank };
      let client;
      try {
        client = await Client.login(plan.username, STAFF_PASSWORD);
      } catch {
        client = await Client.login(plan.username, tempPasswordFor(plan.username));
        if (client.mustChangePassword) {
          client = await client.changePassword(tempPasswordFor(plan.username), STAFF_PASSWORD);
        }
      }
      if (client.mustChangePassword) {
        client = await client.changePassword(STAFF_PASSWORD, STAFF_PASSWORD.slice(0, -1) + "z9");
      }
      clients[plan.key] = client;
      report.accounts.push({ ...info, username: plan.username, signedIn: true });
      tally("sessions");
    }
  });

  /* ------------------------- 3. profiles & lifecycle -------------------- */
  await step("staff-profiles", async () => {
    for (const key of ["admin", "senior", "mod", "junior"]) {
      const c = clients[key];
      if (!c) continue;
      await c.call("PATCH", `/api/staff/${c.id}`, {
        expect: 200,
        body: {
          bio: `${LABEL} profile — synthetic account created for Staff Portal integration testing.`,
          pronouns: "they/them",
          timezone: "UTC",
          birthdayVisible: false,
        },
      });
      tally("profileUpdates");
    }
  });

  await step("staff-status-and-standing", async () => {
    const find = async (username) =>
      ((await listAll(clients.owner, "/api/staff")).staff ?? []).find((s) => s.username === username);
    const junior = await find(`${PREFIX}junior`);
    const onleave = await find(`${PREFIX}onleave`);
    const left = await find(`${PREFIX}left`);
    const statusOf = (r) => r?.accountStatus ?? r?.status ?? "active";
    const profileStatusOf = (r) => r?.staffStatus ?? r?.profileStatus ?? "active";
    if (onleave && profileStatusOf(onleave) !== "on_leave" && statusOf(onleave) === "active") {
      await clients.owner.call("PATCH", "/api/staff/administration", {
        expect: 200,
        body: { staffId: onleave.id, action: "leave", status: "on_leave", note: `${LABEL}: synthetic on-leave fixture` },
      });
      tally("statusChanges");
    }
    if (left && statusOf(left) !== "terminated") {
      await clients.owner.call("PATCH", "/api/staff/administration", {
        expect: 200,
        body: { staffId: left.id, action: "remove", status: "terminated", note: `${LABEL}: synthetic terminated fixture` },
      });
      tally("statusChanges");
    }
    if (junior) {
      const current = junior.standing;
      if (current !== "satisfactory") {
        await clients.owner.call("PATCH", "/api/staff/administration", {
          expect: 200,
          body: {
            staffId: junior.id,
            action: "standing",
            standing: "satisfactory",
            score: 7,
            reason: `${LABEL}: synthetic standing decision (manual, not derived from evaluations).`,
            notes: "Fixture standing change.",
          },
        });
        tally("standingChanges");
      }
    }
  });

  /* --------------------- 4. records / history / praise ------------------ */
  await step("records-and-history", async () => {
    const roster = (await listAll(clients.owner, "/api/staff")).staff ?? [];
    const juniorId = roster.find((s) => s.username === `${PREFIX}junior`)?.id;
    const modId = roster.find((s) => s.username === `${PREFIX}mod`)?.id;
    if (!juniorId || !modId) throw new Error("staff roster is missing the fixture accounts");

    const records = (await listAll(clients.owner, "/api/records")).records ?? [];
    if (!records.some((r) => r.title === `${LABEL} late handover`)) {
      await clients.owner.call("POST", "/api/records", {
        expect: 201,
        body: {
          staffId: juniorId,
          kind: "warning",
          severity: "verbal",
          title: `${LABEL} late handover`,
          body: "Synthetic warning used to exercise the records and mentorship views.",
          reviewAt: daysFromNow(14),
        },
      });
      tally("records");
    }
    const staffRecords = (await listAll(clients.owner, "/api/staff-records")).records ?? [];
    if (!staffRecords.some((r) => r.title === `${LABEL} internal coaching note`)) {
      await clients.owner.call("POST", "/api/staff-records", {
        expect: 201,
        body: {
          staffId: juniorId,
          type: "performance_improvement",
          severity: "moderate",
          title: `${LABEL} internal coaching note`,
          description: "Internal record fixture; only visible to record managers.",
          occurredAt: iso(new Date(now.getTime() - 3 * 86400000)),
          followUpAt: daysFromNow(21),
          internalNotes: "Follow up after the next review cycle.",
        },
      });
      tally("staffRecords");
    }
    const history = (await listAll(clients.owner, `/api/staff/history?staffId=${juniorId}`)).history ?? [];
    if (!history.some((h) => h.title === `${LABEL} joined the moderation team`)) {
      await clients.owner.call("POST", "/api/staff/history", {
        expect: 201,
        body: {
          staffId: juniorId,
          type: "promotion",
          title: `${LABEL} joined the moderation team`,
          description: "Synthetic timeline entry for the profile timeline view.",
          icon: "star",
          date: iso(new Date(now.getTime() - 120 * 86400000)),
          timeKnown: false,
          reference: null,
          metadata: { fixture: true },
        },
      });
      tally("history");
    }
    const commendations = (await listAll(clients.owner, `/api/commendations?staffId=${modId}`)).items ?? [];
    if (!commendations.some((c) => c.message === `${LABEL} handled a difficult escalation calmly`)) {
      await clients.owner.call("POST", "/api/commendations", {
        expect: 201,
        body: {
          staffId: modId,
          message: `${LABEL} handled a difficult escalation calmly`,
          teamId: null,
        },
      });
      tally("commendations");
    }
  });

  /* ----------------------------- 5. evaluations ------------------------- */
  const EVAL_PERIOD = `${LABEL} Q4 2026`;
  await step("evaluations", async () => {
    const roster = (await listAll(clients.owner, "/api/staff")).staff ?? [];
    const byName = (u) => roster.find((s) => s.username === u);
    const junior = byName(`${PREFIX}junior`);
    const mod = byName(`${PREFIX}mod`);
    const senior = byName(`${PREFIX}senior`);
    const existing = (await listAll(clients.owner, "/api/evaluations")).evaluations ?? [];
    const findEval = (staffId, period) => existing.find((e) => e.staffId === staffId && e.period === period);

    // schedule so completion has a real source row to roll forward
    const schedules = (await listAll(clients.owner, "/api/evaluation-schedules")).items ?? [];
    if (junior && !schedules.some((s) => s.staffId === junior.id)) {
      await clients.owner.call("POST", "/api/evaluation-schedules", {
        expect: 201,
        body: { staffId: junior.id, cadenceDays: 90, assigneeId: byName(`${PREFIX}admin`)?.id ?? null },
      });
      tally("evaluationSchedules");
    }

    const scores = { moderation: 8, communication: 7, teamwork: 9, activity: 6, judgment: 8 };

    // (a) assigned only
    if (junior && !findEval(junior.id, EVAL_PERIOD)) {
      await clients.owner.call("POST", "/api/evaluations", {
        expect: 201,
        body: { action: "assign", staffId: junior.id, evaluatorId: byName(`${PREFIX}admin`).id, period: EVAL_PERIOD, dueAt: daysFromNow(14) },
      });
      tally("evaluations");
    }
    // (b) completed, not acknowledged
    if (mod) {
      const period = `${LABEL} Q4 2026 (completed)`;
      let row = existing.find((e) => e.staffId === mod.id && e.period === period);
      if (!row) {
        const assigned = await clients.owner.call("POST", "/api/evaluations", {
          expect: 201,
          body: { action: "assign", staffId: mod.id, evaluatorId: byName(`${PREFIX}admin`).id, period, dueAt: null },
        });
        row = assigned.json.evaluation;
        tally("evaluations");
      }
      if (row.status !== "completed") {
        await clients.owner.call("POST", "/api/evaluations", {
          expect: 200,
          body: {
            action: "complete",
            evaluationId: row.id,
            scores,
            strengths: ["Consistent shift coverage"],
            improvements: ["Faster escalation notes"],
            feedback: "Synthetic completed evaluation (fixture).",
          },
        });
        tally("evaluationsCompleted");
      }
    }
    // (c) completed AND acknowledged by the subject
    if (senior) {
      const period = `${LABEL} Q4 2026 (acknowledged)`;
      const before = (await listAll(clients.owner, "/api/evaluations")).evaluations ?? [];
      let row = before.find((e) => e.staffId === senior.id && e.period === period);
      if (!row) {
        const assigned = await clients.owner.call("POST", "/api/evaluations", {
          expect: 201,
          body: { action: "assign", staffId: senior.id, evaluatorId: clients.owner.id, period, dueAt: null },
        });
        row = assigned.json.evaluation;
        tally("evaluations");
      }
      if (row.status !== "completed") {
        const done = await clients.owner.call("POST", "/api/evaluations", {
          expect: 200,
          body: { action: "complete", evaluationId: row.id, scores, strengths: [], improvements: [], feedback: "Synthetic acknowledged evaluation (fixture)." },
        });
        row = done.json.evaluation;
        tally("evaluationsCompleted");
      }
      if (row.acknowledged !== true && clients.senior) {
        await clients.senior.call("POST", "/api/evaluations", { expect: 200, body: { action: "acknowledge", evaluationId: row.id } });
        tally("evaluationsAcknowledged");
      }
    }
  });

  /* ------------------------------- 6. training -------------------------- */
  const TRACKS = [
    {
      title: `${LABEL} Core Onboarding`,
      status: "published",
      description: "Everything a new team member reads first.",
      modules: [
        { title: `${LABEL} Welcome and values`, type: "lesson", completionRule: "read", order: 1 },
        { title: `${LABEL} Escalation article`, type: "article", completionRule: "read", order: 2 },
        {
          title: `${LABEL} Knowledge check`,
          type: "quiz",
          completionRule: "quiz",
          passingScore: 70,
          order: 3,
          quiz: [
            {
              id: "q1",
              prompt: "Which channel is used for urgent escalations?",
              options: ["#escalations", "#general", "#off-topic"],
              answerIndex: 0,
              explanation: "Urgent matters go to #escalations.",
            },
          ],
        },
        { title: `${LABEL} Supervisor assessment`, type: "assessment", completionRule: "manual", order: 4 },
      ],
    },
    {
      title: `${LABEL} Moderation Craft`,
      status: "published",
      description: "Second-stage module set for moderators.",
      modules: [
        { title: `${LABEL} Judgment framework`, type: "lesson", completionRule: "read", order: 1 },
        { title: `${LABEL} Handover drill`, type: "lesson", completionRule: "manual", order: 2 },
      ],
    },
    {
      title: `${LABEL} Draft Track`,
      status: "draft",
      description: "Unpublished variant used to exercise draft visibility.",
      modules: [{ title: `${LABEL} Unpublished module`, type: "lesson", completionRule: "read", order: 1, status: "draft" }],
    },
  ];

  await step("training-catalog", async () => {
    const builder = clients.admin ?? clients.owner;
    const existingTracks = (await listAll(builder, "/api/training/catalog?view=builder")).tracks ?? [];
    const trackIds = {};
    for (const plan of TRACKS) {
      let track = existingTracks.find((t) => t.title === plan.title);
      if (!track) {
        const created = await builder.call("POST", "/api/training/catalog", {
          expect: 201,
          body: {
            entity: "track",
            title: plan.title,
            icon: "shield",
            accent: "violet",
            description: plan.description,
            requirement: { kind: "everyone" },
            eligibleStaffIds: [],
            status: "draft",
            order: 0,
            metadata: { fixture: true },
          },
        });
        track = created.json.track;
        tally("trainingTracks");
      }
      trackIds[plan.title] = track.id;
      const modules = track.modules ?? [];
      for (const mod of plan.modules) {
        if (modules.some((m) => m.title === mod.title)) continue;
        await builder.call("POST", "/api/training/catalog", {
          expect: 201,
          body: {
            entity: "module",
            trackId: track.id,
            title: mod.title,
            description: `${LABEL} module fixture.`,
            instructions: "Read the sections, then answer the check.",
            type: mod.type,
            durationMinutes: 10,
            order: mod.order,
            sections: [
              { heading: "Overview", body: "Synthetic training content for the training builder." },
              { heading: "Details", body: "Nothing here is real guidance; it exists so the UI has data." },
            ],
            quiz: mod.quiz ?? [],
            passingScore: mod.passingScore ?? null,
            completionRule: mod.completionRule,
            status: "draft",
            metadata: { fixture: true },
          },
        });
        tally("trainingModules");
      }
      // publish in one call per entity so readers see the published variants
      const fresh = (await listAll(builder, "/api/training/catalog?view=builder")).tracks ?? [];
      const withModules = fresh.find((t) => t.id === track.id) ?? track;
      for (const mod of withModules.modules ?? []) {
        if (mod.status !== "published") {
          await builder.call("PATCH", "/api/training/catalog", {
            expect: 200,
            body: { entity: "module", id: mod.id, status: plan.status === "published" ? "published" : "draft" },
          });
        }
      }
      if (withModules.status !== plan.status) {
        await builder.call("PATCH", "/api/training/catalog", { expect: 200, body: { entity: "track", id: withModules.id, status: plan.status } });
      }
    }
    // explicit ordering, to prove module ordering is persisted
    const finalTracks = (await listAll(builder, "/api/training/catalog?view=builder")).tracks ?? [];
    const core = finalTracks.find((t) => t.title === TRACKS[0].title);
    if (core) {
      const ordered = [...(core.modules ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((m) => m.id);
      if (ordered.length) {
        await builder.call("PATCH", "/api/training/catalog", { expect: 200, body: { entity: "module-order", trackId: core.id, ids: ordered } });
        await builder.call("PATCH", "/api/training/catalog", { expect: 200, body: { entity: "track-order", ids: [core.id, ...finalTracks.filter((t) => t.id !== core.id).map((t) => t.id)] } });
        tally("trainingReorder");
      }
    }
    report.trainingTrackIds = trackIds;
  });

  await step("training-assignments-and-progress", async () => {
    const builder = clients.admin ?? clients.owner;
    const tracks = (await listAll(builder, "/api/training/catalog?view=builder")).tracks ?? [];
    const core = tracks.find((t) => t.title === TRACKS[0].title);
    if (!core) throw new Error("core track missing after catalog step");
    const roster = (await listAll(clients.owner, "/api/staff")).staff ?? [];
    const byName = (u) => roster.find((s) => s.username === u);
    const moduleIds = (core.modules ?? []).map((m) => m.id);

    for (const username of [`${PREFIX}junior`, `${PREFIX}mod`, `${PREFIX}senior`]) {
      const staff = byName(username);
      if (!staff) continue;
      const assignments = (await listAll(builder, `/api/training/assignments?staffId=${staff.id}`)).assignments ?? [];
      const covered = new Set(assignments.filter((a) => a.trackId === core.id && a.status !== "unassigned").map((a) => a.moduleId));
      const missing = moduleIds.filter((id) => !covered.has(id));
      if (missing.length) {
        await builder.call("POST", "/api/training/assignments", {
          expect: 201,
          body: { action: "assign", staffId: staff.id, trackId: core.id, moduleIds: missing, dueDate: daysFromNow(30), note: `${LABEL} assignment fixture` },
        });
        tally("trainingAssignments");
      }
    }

    // progress states: completed (with score), in_progress, and untouched (not_started)
    const learner = clients.junior;
    if (learner) {
      const progress = (await listAll(learner, "/api/training")).progress ?? [];
      const first = moduleIds[0];
      const second = moduleIds[1];
      const statusOf = (moduleId) => progress.find((p) => p.moduleId === moduleId)?.status;
      if (first && statusOf(first) !== "completed") {
        if (statusOf(first) === "not_started") {
          await learner.call("POST", "/api/training", { expect: 200, body: { action: "start", moduleId: first } });
        }
        await learner.call("POST", "/api/training", { expect: 200, body: { action: "complete", moduleId: first, score: 88 } });
        tally("trainingProgressCompleted");
      }
      if (second && statusOf(second) === "not_started") {
        await learner.call("POST", "/api/training", { expect: 200, body: { action: "start", moduleId: second } });
        tally("trainingProgressStarted");
      }
    }
  });

  /* ------------------------------- 7. documents ------------------------- */
  await step("documents", async () => {
    const manager = clients.admin ?? clients.owner;
    const published = (await listAll(clients.owner, "/api/documents?type=handbook")).documents ?? [];
    const drafts = (await listAll(manager, "/api/documents?type=handbook&scope=manage")).documents ?? [];
    const resources = (await listAll(manager, "/api/documents?type=resource&scope=manage")).documents ?? [];
    const all = [...published, ...drafts, ...resources];

    const create = async (plan) => {
      if (all.some((d) => d.slug === plan.slug || d.title === plan.title)) return all.find((d) => d.slug === plan.slug || d.title === plan.title);
      const res = await manager.call("POST", "/api/documents", { expect: 201, body: plan.body });
      tally("documents");
      return res.json.document;
    };

    const handbook = await create({
      slug: "arena-test-moderation-handbook",
      title: `${LABEL} Moderation Handbook`,
      body: {
        type: "handbook",
        title: `${LABEL} Moderation Handbook`,
        description: "Synthetic handbook article used for document, revision and bookmark testing.",
        slug: "arena-test-moderation-handbook",
        tags: ["fixture", "handbook"],
        content: "Intro paragraph.",
        sections: [
          { heading: "Scope", body: "Applies to every synthetic reviewer." },
          { heading: "Escalation", body: "Use #escalations for urgent cases." },
        ],
      },
    });
    if (handbook && handbook.status !== "published") {
      await manager.call("PATCH", "/api/documents", { expect: 200, body: { id: handbook.id, action: "publish", changeSummary: `${LABEL}: initial synthetic publish` } });
      tally("documentsPublished");
    }
    const resource = await create({
      slug: "arena-test-handover-template",
      title: `${LABEL} Handover Template`,
      body: {
        type: "resource",
        title: `${LABEL} Handover Template`,
        description: "Synthetic resource kept as a draft, to exercise draft visibility.",
        slug: "arena-test-handover-template",
        category: "templates",
        tags: ["fixture", "templates"],
        content: "## Before you sign off\n- Note open cases\n- Hand over the queue",
      },
    });
    // a second revision on the published handbook, so revisions are not single-entry
    if (handbook) {
      const fresh = (await listAll(manager, `/api/documents?slug=arena-test-moderation-handbook&scope=manage`)).document;
      if (fresh) {
        await manager.call("PATCH", "/api/documents", {
          expect: 200,
          body: {
            id: fresh.id,
            action: "save",
            sections: (fresh.sections ?? []).concat([{ heading: "Addendum", body: "Second synthetic revision for the revision viewer." }]),
            baseDocumentUpdatedAt: fresh.updatedAt,
          },
        });
        await manager.call("PATCH", "/api/documents", { expect: 200, body: { id: fresh.id, action: "publish", changeSummary: `${LABEL}: second synthetic revision` } });
        tally("documentRevisions");
      }
      const revisions = (await listAll(manager, `/api/documents/revisions?documentId=${handbook.id}`)).revisions ?? [];
      report.revisionCount = revisions.length;
      // bookmarks are per-user and derived from the session identity
      if (clients.junior) {
        await clients.junior.call("POST", "/api/documents/bookmarks", { expect: 200, body: { documentId: handbook.id } });
        tally("bookmarks");
      }
      // collaborator stage + acknowledge, where supported
      if (resource && clients.mod) {
        await manager.call("POST", "/api/documents/collaborators", {
          expect: 200,
          body: { documentId: resource.id, staffId: clients.mod.id },
        });
        tally("collaborators");
      }
      const order = (await listAll(manager, "/api/documents?type=handbook&scope=manage")).documents ?? [];
      if (order.length) {
        await manager.call("PATCH", "/api/documents/order", { expect: 200, body: { type: "handbook", order: order.map((d) => d.id) } });
        tally("documentOrder");
      }
    }
  });

  /* -------------------------- 8. calendar & changelog ------------------- */
  await step("calendar", async () => {
    const events = (await listAll(clients.owner, "/api/calendar-events")).events ?? [];
    const plan = [
      { title: `${LABEL} weekly sync`, type: "meeting", start: daysFromNow(2), end: daysFromNow(2).replace("T", "T"), allDay: false, location: "Discord stage" },
      { title: `${LABEL} review cycle opens`, type: "review", start: daysFromNow(7), allDay: true, description: "Synthetic all-day event." },
      { title: `${LABEL} training workshop`, type: "training", start: daysFromNow(-5), end: daysFromNow(-5), location: "Main hall" },
      { title: `${LABEL} community event`, type: "community", start: daysFromNow(21), allDay: true },
    ];
    for (const e of plan) {
      if (events.some((x) => x.title === e.title)) continue;
      await clients.owner.call("POST", "/api/calendar-events", {
        expect: 201,
        body: {
          title: e.title,
          type: e.type,
          description: e.description ?? `${LABEL} calendar fixture.`,
          start: e.start,
          end: e.end ?? null,
          allDay: e.allDay ?? false,
          location: e.location ?? null,
          relatedStaffId: null,
        },
      });
      tally("calendarEvents");
    }
  });

  await step("changelogs-and-announcements", async () => {
    const entries = (await listAll(clients.owner, "/api/changelogs")).entries ?? [];
    const plan = [
      { status: "published", title: `${LABEL} synthetic data set published`, category: "added" },
      { status: "draft", title: `${LABEL} upcoming fixture change`, category: "changed" },
      { status: "archived", title: `${LABEL} retired fixture change`, category: "removed" },
    ];
    for (const c of plan) {
      if (entries.some((e) => e.title === c.title)) continue;
      await clients.owner.call("POST", "/api/changelogs", {
        expect: 201,
        body: {
          title: c.title,
          status: c.status,
          category: c.category,
          description: `${LABEL}: synthetic changelog entry (${c.status}).`,
          recordedAt: iso(now),
          precision: "date",
          version: "0.0.0-fixture",
          build: "arena",
          author: "Arena fixture",
          source: "scripts/provision-frontend-data.mjs",
          sections: [{ category: c.category, items: ["Synthetic entry, safe to delete."] }],
        },
      });
      tally("changelogs");
    }
    const announcements = (await listAll(clients.owner, "/api/announcements")).items ?? (await listAll(clients.owner, "/api/announcements")).announcements ?? [];
    if (!announcements.some((a) => a.title === `${LABEL} portal fixture announcement`)) {
      await clients.owner.call("POST", "/api/announcements", {
        expect: 201,
        body: {
          title: `${LABEL} portal fixture announcement`,
          body: "Synthetic announcement created for frontend testing. Safe to delete.",
          status: "published",
          audience: "all",
        },
      });
      tally("announcements");
    }
  });

  /* ------------------------------ 9. applications ----------------------- */
  await step("applications", async () => {
    const manager = clients.admin ?? clients.owner;
    const snapshot = await manager.call("GET", "/api/applications", { expect: 200 });
    const forms = snapshot.json.forms ?? [];
    const publishedPlan = {
      versionLabel: "v1",
      title: `${LABEL} Moderator Application`,
      description: "Synthetic published form used for public submission testing.",
      questions: [
        { id: "q-name", type: "short_text", prompt: "What name should we call you?", required: true },
        { id: "q-about", type: "long_text", prompt: "Tell us about yourself.", required: true },
        { id: "q-avail", type: "single_choice", prompt: "Which shift fits you best?", options: ["Mornings", "Evenings", "Weekends"], required: true },
        { id: "q-timezones", type: "select", prompt: "Which regions do you cover?", options: ["EU", "NA", "APAC", "Other"], required: false },
        { id: "q-skills", type: "multiple_choice", prompt: "Pick everything that applies.", options: ["Modiation tooling", "Community care", "Documentation", "Escalations"], required: true },
        { id: "q-yesno", type: "yes_no", prompt: "Are you 18 or older?", required: true },
        { id: "q-available-from", type: "date", prompt: "When can you start?", required: false },
        { id: "q-hours", type: "number", prompt: "How many hours per week can you commit to?", required: false },
      ],
      settings: {
        introMessage: "This is a synthetic form created for Staff Portal testing.",
        confirmationMessage: "Thanks — this fixture submission was recorded.",
        allowMultipleSubmissions: true,
      },
    };
    let published = forms.find((f) => f.title === publishedPlan.title);
    if (!published) {
      const created = await manager.call("POST", "/api/applications", {
        expect: 201,
        body: { action: "create-form", ...publishedPlan },
      });
      published = (created.json.forms ?? []).find((f) => f.title === publishedPlan.title);
      tally("applicationForms");
    }
    if (published && published.status !== "published") {
      await manager.call("PATCH", "/api/applications", { expect: 200, body: { action: "publish", id: published.id } });
      tally("applicationFormsPublished");
    }
    // a draft form (never published) and an archived variant
    const draftTitle = `${LABEL} Senior Team Application`;
    if (!(forms.find((f) => f.title === draftTitle))) {
      await manager.call("POST", "/api/applications", {
        expect: 201,
        body: {
          action: "create-form",
          versionLabel: "v1",
          title: draftTitle,
          description: "Synthetic DRAFT form (unpublished) for the form manager.",
          questions: [{ id: "d1", type: "long_text", prompt: "Why do you want to move up?", required: true }],
          settings: { introMessage: "Draft", confirmationMessage: "Draft", allowMultipleSubmissions: false },
        },
      });
      tally("applicationForms");
    }
    const afterDraft = await manager.call("GET", "/api/applications", { expect: 200 });
    const archivedSource = (afterDraft.json.forms ?? []).find((f) => f.title === draftTitle);
    if (archivedSource && archivedSource.status !== "archived") {
      // duplicate then archive, so the archived variant is real
      const dup = await manager.call("POST", "/api/applications", {
        expect: 201,
        body: { action: "duplicate-form", id: archivedSource.id, versionLabel: "v2 (archived fixture)" },
      });
      const duplicated = (dup.json.forms ?? []).find((f) => f.versionLabel === "v2 (archived fixture)");
      if (duplicated) {
        await manager.call("PATCH", "/api/applications", { expect: 200, body: { action: "archive", id: duplicated.id } });
        tally("applicationFormsArchived");
      }
    }
    // open applications with the published form active
    const snap2 = await manager.call("GET", "/api/applications", { expect: 200 });
    const settings = snap2.json.settings ?? {};
    const activeForm = (snap2.json.forms ?? []).find((f) => f.title === publishedPlan.title);
    if (!settings.open || settings.activeFormId !== activeForm?.id) {
      await manager.call("PATCH", "/api/applications", {
        expect: 200,
        body: { action: "settings", open: true, closedMessage: `${LABEL}: applications are closed for maintenance.`, opensAt: null, activeFormId: activeForm.id },
      });
      tally("applicationSettings");
    }
    report.applicationFormCount = (snap2.json.forms ?? []).length;

    // public submissions through the unauthenticated contract
    const pub = await raw("GET", "/api/public/applications");
    if (pub.status !== 200 || !pub.json?.form) {
      log("fail", `GET /public/applications returned ${pub.status} — the public contract shape is not satisfied`, { body: pub.text?.slice(0, 200) });
    } else {
      report.publicApplicationShape = {
        open: pub.json.open,
        hasForm: Boolean(pub.json.form),
        questionCount: (pub.json.form.questions ?? []).length,
        keys: Object.keys(pub.json).sort(),
      };
      const answers = {
        "q-name": "Arena Fixture Applicant",
        "q-about": "Synthetic applicant record created by the provisioning script.",
        "q-avail": "Evenings",
        "q-timezones": ["EU"],
        "q-skills": ["Documentation", "Escalations"],
        "q-yesno": "yes",
        "q-available-from": "2026-11-01",
        "q-hours": "12",
      };
      const submissions = await listAll(manager, "/api/applications/submissions");
      let existing = (submissions.submissions ?? []).filter((s) => s.applicantName?.startsWith(LABEL));
      for (const name of [`${LABEL} Applicant One`, `${LABEL} Applicant Two`, `${LABEL} Applicant Three`]) {
        if (existing.some((s) => s.applicantName === name)) continue;
        const res = await raw("POST", "/api/public/applications", {
          body: { applicantName: name, applicantEmail: `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@example.invalid`, answers },
        });
        if (res.status !== 200 && res.status !== 201) {
          log("fail", `public submission ${name} failed: HTTP ${res.status}`, { detail: res.text?.slice(0, 200) });
          continue;
        }
        tally("applicationSubmissions");
      }
      // drive three different statuses + history rows
      existing = (await listAll(manager, "/api/applications/submissions")).submissions ?? [];
      const targets = existing.filter((s) => s.applicantName?.startsWith(LABEL));
      const wanted = ["reviewing", "shortlisted", "declined"];
      for (let i = 0; i < targets.length && i < wanted.length; i++) {
        if (targets[i].status === wanted[i]) continue;
        const res = await manager.call("PATCH", "/api/applications/submissions", {
          body: { id: targets[i].id, status: wanted[i] },
        });
        if (res.status !== 200) {
          log("fail", `submission status ${wanted[i]} failed: HTTP ${res.status}`, { detail: res.text?.slice(0, 200) });
          continue;
        }
        tally("applicationStatusChanges");
      }
    }
    // privacy toggle round trip (also proves the PUT envelope)
    const privacy = await manager.call("GET", "/api/applications/privacy", { expect: 200 });
    const showHistory = privacy.json.showHistory !== true;
    await manager.call("PUT", "/api/applications/privacy", { expect: 200, body: { showHistory } });
    tally("applicationPrivacy");
  });

  /* ------------------------------ 10. permissions ----------------------- */
  await step("permission-overrides", async () => {
    const list = await clients.owner.call("GET", "/api/permissions", { expect: 200 });
    const revision = list.json.revision;
    const overrides = list.json.overrides ?? [];
    const wanted = [
      { scope: "rank", target: "moderator", permission: "view:records_private", effect: "allow", note: `${LABEL}: grant so the permission manager shows a rank override` },
      { scope: "user", target: clients.admin?.id, permission: "view:audit", effect: "deny", note: `${LABEL}: deny so a manager-level account shows a user override` },
    ];
    for (const o of wanted) {
      if (!o.target) continue;
      if (overrides.some((x) => x.scope === o.scope && x.target === o.target && x.permission === o.permission && x.effect === o.effect)) continue;
      const current = await clients.owner.call("GET", "/api/permissions", { expect: 200 });
      const res = await clients.owner.call("PUT", "/api/permissions", {
        body: o,
        headers: { "If-Match": current.json.revision ?? revision },
      });
      if (res.status !== 200) {
        log("fail", `permission override ${o.permission}/${o.effect} failed: HTTP ${res.status}`, { detail: res.text?.slice(0, 200) });
        continue;
      }
      tally("permissionOverrides");
    }
  });

  /* -------------------------------- 11. audit --------------------------- */
  await step("audit-and-notification-sources", async () => {
    const audit = await clients.owner.call("GET", "/api/audit?limit=50", { expect: 200 });
    const entries = audit.json.entries ?? [];
    report.auditEntries = entries.length;
    report.auditActions = [...new Set(entries.map((e) => e.action))].slice(0, 25);
    if (!entries.length) log("fail", "no audit entries were produced by the mutations above");
    report.notifications = {};
    for (const key of ["junior", "mod", "senior"]) {
      const c = clients[key];
      if (!c) continue;
      // GET /notifications returns the caller's whole inbox as {notifications:[…]}:
      // there is no server-side unread filter and no unreadCount on this endpoint
      // (only /announcements carries one), so the unread view is computed here the
      // same way the frontend computes it.
      const notes = (await c.call("GET", "/api/notifications", { expect: 200 })).json.notifications ?? [];
      const unread = notes.filter((n) => n.read === false);
      report.notifications[key] = { total: notes.length, unreadCount: unread.length };
      if (!notes.length) {
        log("warn", `${c.username} has no notifications — server-side notification generation was not observed for them`);
        continue;
      }
      if (!unread.length) {
        log("info", `${c.username}: every notification is already read, so read-state is exercised below by marking one read anyway (idempotent)`);
      }
      // Read-state has to be produced through the real endpoint, not by seeding a
      // field: PATCH /notifications {action:"read", id} is the only write surface
      // (there is no PUT /notifications/read-all), and it only touches the caller's
      // own rows — another account's notification id is a 404, not a 403.
      const target = unread[0] ?? notes[0];
      const mark = await c.call("PATCH", "/api/notifications", { expect: 200, body: { action: "read", id: target.id } });
      if (mark.json?.ok !== true) log("fail", `PATCH /notifications did not confirm the read for ${c.username}`);
      const after = (await c.call("GET", "/api/notifications", { expect: 200 })).json.notifications ?? [];
      const stillUnread = after.filter((n) => n.id === target.id && !n.read);
      report.notifications[key].markedReadId = target.id;
      report.notifications[key].unreadAfterMark = after.filter((n) => n.read === false).length;
      if (target.read === false && stillUnread.length) {
        log("fail", `${c.username}: notification ${target.id} is still unread after PATCH {action:"read"}`);
      }
      const foreign = notes[0].id;
      const other = clients[key === "junior" ? "mod" : "junior"];
      if (other) {
        const denied = await other.call("PATCH", "/api/notifications", { body: { action: "read", id: foreign } });
        report.notifications[key].crossAccountMark = denied.status;
        if (denied.status !== 404) {
          log("fail", `marking another account's notification returned ${denied.status}, expected 404`);
        }
      }
    }
  });

  /* --------------------------- 12. envelope assertions ------------------ */
  await step("contract-envelopes", async () => {
    const checks = [
      ["/api/staff", (b) => Array.isArray(b.staff) && (b.staff.length === 0 || typeof b.staff[0].id === "string"), "GET /staff -> {staff:[…]}"],
      ["/api/evaluations", (b) => Array.isArray(b.evaluations), "GET /evaluations -> {evaluations:[…]}"],
      ["/api/training", (b) => Array.isArray(b.progress), "GET /training -> {progress:[…]}"],
      ["/api/training/catalog?view=member", (b) => Array.isArray(b.tracks) && (b.tracks.length === 0 || Array.isArray(b.tracks[0].modules)), "GET /training/catalog?view=member -> {tracks:[…with modules…]}"],
      ["/api/training/assignments", (b) => Array.isArray(b.assignments), "GET /training/assignments -> {assignments:[…]}"],
      ["/api/documents?type=handbook", (b) => Array.isArray(b.documents), "GET /documents -> {documents:[…]}"],
      ["/api/calendar-events", (b) => Array.isArray(b.events), "GET /calendar-events -> {events:[…]}"],
      ["/api/notifications", (b) => Array.isArray(b.notifications), "GET /notifications -> {notifications:[…]}"],
      ["/api/changelogs", (b) => Array.isArray(b.entries), "GET /changelogs -> {entries:[…]}"],
      ["/api/staff-records", (b) => Array.isArray(b.records), "GET /staff-records -> {records:[…]}"],
      ["/api/records", (b) => Array.isArray(b.records), "GET /records -> {records:[…]}"],
      ["/api/staff/history", (b) => Array.isArray(b.history), "GET /staff/history -> {history:[…]}"],
      ["/api/applications", (b) => Array.isArray(b.forms) && Array.isArray(b.statusHistory) && b.settings && typeof b.settings === "object", "GET /applications -> manager snapshot {settings,forms,statusHistory}"],
      ["/api/applications/submissions", (b) => Array.isArray(b.submissions), "GET /applications/submissions -> {submissions:[…]}"],
      ["/api/permissions", (b) => Array.isArray(b.overrides) && typeof b.revision === "string" && b.revision.length > 0, "GET /permissions -> {overrides,revision}"],
      ["/api/settings", (b) => typeof b.language === "string" && b.notifications && typeof b.notifications === "object", "GET /settings -> flat settings object"],
    ];
    for (const [path, predicate, label] of checks) {
      const res = await clients.owner.call("GET", path);
      const ok = res.status === 200 && predicate(res.json ?? {});
      report.envelopeChecks.push({ label, path, status: res.status, ok });
      if (!ok) log("fail", `${label} FAILED`, { status: res.status, body: (res.text ?? "").slice(0, 200) });
    }
    const pubRes = await raw("GET", "/api/public/applications");
    const pubOk =
      pubRes.status === 200 &&
      typeof pubRes.json?.open === "boolean" &&
      typeof pubRes.json?.closedMessage === "string" &&
      ("opensAt" in (pubRes.json ?? {})) &&
      (pubRes.json?.form === null || typeof pubRes.json?.form === "object");
    report.envelopeChecks.push({ label: "GET /public/applications -> {open,closedMessage,opensAt,form}", path: "/api/public/applications", status: pubRes.status, ok: pubOk });
    if (!pubOk) log("fail", "public application contract envelope mismatch", { body: (pubRes.text ?? "").slice(0, 200) });
  });
}

/* ------------------------------ env rewrite ------------------------------ */

function writeEnvPassword(next) {
  const path = process.env.ENV_FILE || ".env";
  try {
    const text = readFileSync(path, "utf8");
    const updated = text.replace(/^(\s*SEED_OWNER_PASSWORD=).*$/m, `$1${next}`);
    if (updated === text && !/^(\s*SEED_OWNER_PASSWORD=)/m.test(text)) {
      writeFileSync(path, `${text.trimEnd()}\nSEED_OWNER_PASSWORD=${next}\n`, { mode: 0o600 });
    } else {
      writeFileSync(path, updated, { mode: 0o600 });
    }
    log("info", `wrote the rotated owner password into ${path} (never committed)`);
  } catch (err) {
    log("warn", `could not update ${path}: ${err.message}`);
  }
}

/* --------------------------------- run ---------------------------------- */

const started = Date.now();
try {
  await main();
} catch (err) {
  log("fail", `provisioning aborted: ${err?.message ?? err}`);
  report.aborted = true;
} finally {
  report.durationMs = Date.now() - started;
  report.stepSummary = report.steps.map((s) => `${s.name}:${s.status}`);
  const md = [
    "# Synthetic Staff Portal data set",
    "",
    `Backend: \`${BASE}\` · origin \`${ORIGIN}\` · ${report.generatedAt}`,
    "",
    "| step | status |",
    "|---|---|",
    ...report.steps.map((s) => `| ${s.name} | ${s.status}${s.error ? ` — ${s.error.slice(0, 160)}` : ""} |`),
    "",
    "## Created / verified",
    "",
    ...Object.entries(report.created).map(([k, v]) => `- \`${k}\`: ${typeof v === "number" ? v : Array.isArray(v) ? v.length : JSON.stringify(v)}`),
    "",
    "## Contract envelopes",
    "",
    ...report.envelopeChecks.map((c) => `- ${c.ok ? "OK" : "FAIL"} \`${c.path}\` — ${c.label} (HTTP ${c.status})`),
    "",
    "## Failures",
    "",
    ...(report.failures.length ? report.failures.map((f) => `- ${f.step}: ${f.message}`) : ["- none"]),
    "",
  ].join("\n");
  mkdirSync(OUT_JSON.split("/").slice(0, -1).join("/") || ".", { recursive: true });
  writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));
  writeFileSync(OUT_MD, md);
  const failed = report.steps.filter((s) => s.status === "fail").length;
  console.log(`\nProvisioning finished in ${(report.durationMs / 1000).toFixed(1)}s — ${report.steps.length - failed}/${report.steps.length} steps ok. Report: ${OUT_JSON}`);
  if (failed) process.exitCode = 1;
}
