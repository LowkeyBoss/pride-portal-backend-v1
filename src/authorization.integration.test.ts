/**
 * Authorization against a real MongoDB, through the real route handlers, for
 * every rank: Owner > Admin > Senior Mod > Moderator > Junior Mod.
 *
 *  1. A permission matrix: for each (endpoint, required permission) every rank
 *     is either allowed or gets exactly 403 `forbidden` — never a 5xx, never a
 *     silent pass. Expectations come from the reviewed BASELINE_PERMISSIONS, so
 *     a route that loses its permission check (or checks the wrong one) fails.
 *  2. Cross-user data access (IDOR): records are "mine" unless the caller holds
 *     the management permission.
 *  3. Rank hierarchy: nobody files records/evaluations about staff at or above
 *     their own rank — including themselves.
 *  4. Account lifecycle: temporary passwords gate the portal; disabling an
 *     account revokes its live sessions and blocks login.
 *
 * See src/test-harness.ts for how the database is provisioned.
 */
import { afterAll, describe, expect, it } from "vitest";
import {
  authed,
  call,
  describeResult,
  FRONTEND,
  loginAs,
  PASSWORD,
  seedAccount,
  seedActors,
  startTestDatabase,
  type Actors,
  type CallResult,
  type Handler,
} from "@/test-harness";
import { BASELINE_PERMISSIONS, type Rank } from "@/lib/permissions";

const db = await startTestDatabase();
afterAll(async () => {
  await db.stop();
});

const RANK_OF: Record<keyof Actors, Rank> = {
  owner: "owner",
  admin: "admin",
  senior: "senior_mod",
  mod: "moderator",
  junior: "junior_mod",
};
const ACTOR_KEYS = Object.keys(RANK_OF) as (keyof Actors)[];

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Row = {
  method: Method;
  path: string;
  /** The permission the route is documented to require. */
  perm: string;
  load: () => Promise<Record<string, unknown>>;
  params?: Record<string, string>;
};

/** Parameterless reads: allowed -> 200, otherwise 403. */
const READS: Row[] = [
  { method: "GET", path: "/api/staff", perm: "view:staff", load: () => import("@/app/api/staff/route") },
  { method: "GET", path: "/api/audit", perm: "view:audit", load: () => import("@/app/api/audit/route") },
  { method: "GET", path: "/api/admin/login-history", perm: "view:login_history", load: () => import("@/app/api/admin/login-history/route") },
  { method: "GET", path: "/api/admin/sessions", perm: "view:admin_sessions", load: () => import("@/app/api/admin/sessions/route") },
  { method: "GET", path: "/api/permissions", perm: "view:permissions", load: () => import("@/app/api/permissions/route") },
  { method: "GET", path: "/api/permissions/targets", perm: "view:permissions", load: () => import("@/app/api/permissions/targets/route") },
  { method: "GET", path: "/api/analytics", perm: "view:analytics", load: () => import("@/app/api/analytics/route") },
  { method: "GET", path: "/api/evaluation-schedules", perm: "view:evaluation_schedules", load: () => import("@/app/api/evaluation-schedules/route") },
  { method: "GET", path: "/api/applications", perm: "view:applications", load: () => import("@/app/api/applications/route") },
  { method: "GET", path: "/api/applications/submissions", perm: "view:application_submissions", load: () => import("@/app/api/applications/submissions/route") },
  { method: "GET", path: "/api/staff/activity", perm: "view:staff_activity", load: () => import("@/app/api/staff/activity/route") },
  { method: "GET", path: "/api/dashboard/summary", perm: "view:dashboard", load: () => import("@/app/api/dashboard/summary/route") },
  { method: "GET", path: "/api/settings", perm: "view:settings", load: () => import("@/app/api/settings/route") },
  { method: "GET", path: "/api/notifications", perm: "view:notifications", load: () => import("@/app/api/notifications/route") },
  { method: "GET", path: "/api/training", perm: "view:training", load: () => import("@/app/api/training/route") },
  { method: "GET", path: "/api/training/catalog", perm: "view:training", load: () => import("@/app/api/training/catalog/route") },
  { method: "GET", path: "/api/training/assignments", perm: "view:training", load: () => import("@/app/api/training/assignments/route") },
  { method: "GET", path: "/api/evaluations", perm: "view:evaluations", load: () => import("@/app/api/evaluations/route") },
  { method: "GET", path: "/api/evaluations/templates", perm: "view:evaluations", load: () => import("@/app/api/evaluations/templates/route") },
  { method: "GET", path: "/api/documents", perm: "view:documents", load: () => import("@/app/api/documents/route") },
  { method: "GET", path: "/api/announcements", perm: "view:announcements", load: () => import("@/app/api/announcements/route") },
  { method: "GET", path: "/api/requests", perm: "view:requests", load: () => import("@/app/api/requests/route") },
  { method: "GET", path: "/api/suggestions", perm: "view:suggestions", load: () => import("@/app/api/suggestions/route") },
  { method: "GET", path: "/api/calendar-events", perm: "view:calendar", load: () => import("@/app/api/calendar-events/route") },
  { method: "GET", path: "/api/changelogs", perm: "view:changelog", load: () => import("@/app/api/changelogs/route") },
  { method: "GET", path: "/api/teams", perm: "view:teams", load: () => import("@/app/api/teams/route") },
  { method: "GET", path: "/api/commendations", perm: "view:commendations", load: () => import("@/app/api/commendations/route") },
  { method: "GET", path: "/api/records", perm: "view:records", load: () => import("@/app/api/records/route") },
  { method: "GET", path: "/api/staff-records", perm: "view:records_private", load: () => import("@/app/api/staff-records/route") },
  { method: "GET", path: "/api/backgrounds", perm: "view:backgrounds", load: () => import("@/app/api/backgrounds/route") },
];

/**
 * Mutations sent with an EMPTY body: the permission check runs before body
 * validation, so a rank without the permission gets 403 and a rank with it
 * gets a 4xx validation/not-found error (never 403/401/5xx).
 */
const WRITES: Row[] = [
  { method: "POST", path: "/api/staff", perm: "create:staff", load: () => import("@/app/api/staff/route") },
  { method: "PATCH", path: "/api/staff/administration", perm: "manage:staff", load: () => import("@/app/api/staff/administration/route") },
  { method: "POST", path: "/api/teams", perm: "manage:teams", load: () => import("@/app/api/teams/route") },
  { method: "PATCH", path: "/api/teams/x", perm: "manage:teams", load: () => import("@/app/api/teams/[id]/route"), params: { id: "x" } },
  { method: "POST", path: "/api/teams/x/members", perm: "manage:team_members", load: () => import("@/app/api/teams/[id]/members/route"), params: { id: "x" } },
  { method: "POST", path: "/api/documents", perm: "create:documents", load: () => import("@/app/api/documents/route") },
  { method: "DELETE", path: "/api/documents", perm: "delete:documents", load: () => import("@/app/api/documents/route") },
  { method: "POST", path: "/api/announcements", perm: "create:announcements", load: () => import("@/app/api/announcements/route") },
  { method: "PATCH", path: "/api/announcements/x", perm: "manage:announcements", load: () => import("@/app/api/announcements/[id]/route"), params: { id: "x" } },
  { method: "POST", path: "/api/training/catalog", perm: "manage:training_catalog", load: () => import("@/app/api/training/catalog/route") },
  { method: "POST", path: "/api/training/assignments", perm: "assign:training", load: () => import("@/app/api/training/assignments/route") },
  { method: "POST", path: "/api/records", perm: "create:records", load: () => import("@/app/api/records/route") },
  { method: "PATCH", path: "/api/records", perm: "manage:records", load: () => import("@/app/api/records/route") },
  { method: "POST", path: "/api/staff-records", perm: "create:records", load: () => import("@/app/api/staff-records/route") },
  { method: "DELETE", path: "/api/staff-records", perm: "delete:records", load: () => import("@/app/api/staff-records/route") },
  { method: "POST", path: "/api/evaluations", perm: "create:evaluations", load: () => import("@/app/api/evaluations/route") },
  { method: "POST", path: "/api/evaluation-schedules", perm: "manage:evaluation_schedules", load: () => import("@/app/api/evaluation-schedules/route") },
  { method: "POST", path: "/api/commendations", perm: "create:commendations", load: () => import("@/app/api/commendations/route") },
  { method: "POST", path: "/api/calendar-events", perm: "create:calendar", load: () => import("@/app/api/calendar-events/route") },
  { method: "DELETE", path: "/api/calendar-events", perm: "delete:calendar", load: () => import("@/app/api/calendar-events/route") },
  { method: "POST", path: "/api/changelogs", perm: "create:changelog", load: () => import("@/app/api/changelogs/route") },
  { method: "POST", path: "/api/applications", perm: "manage:applications", load: () => import("@/app/api/applications/route") },
  { method: "PUT", path: "/api/applications/privacy", perm: "manage:application_privacy", load: () => import("@/app/api/applications/privacy/route") },
  { method: "PATCH", path: "/api/applications/submissions", perm: "manage:application_submissions", load: () => import("@/app/api/applications/submissions/route") },
  { method: "POST", path: "/api/admin/sessions", perm: "manage:admin_sessions", load: () => import("@/app/api/admin/sessions/route") },
  { method: "PUT", path: "/api/permissions", perm: "manage:permissions", load: () => import("@/app/api/permissions/route") },
  { method: "DELETE", path: "/api/permissions", perm: "manage:permissions", load: () => import("@/app/api/permissions/route") },
  { method: "PATCH", path: "/api/suggestions", perm: "manage:suggestions", load: () => import("@/app/api/suggestions/route") },
];

let actors: Actors;

describe.runIf(db.ready)("permission matrix: every rank is allowed or gets exactly 403", () => {
  it("seeds one logged-in account per rank", async () => {
    actors = await seedActors("matrix");
    for (const key of ACTOR_KEYS) expect(actors[key].session.status, key).toBe(200);
  });

  it("reads: 200 with the permission, 403 `forbidden` without it", async () => {
    const failures: string[] = [];
    for (const row of READS) {
      const handler = (await row.load())[row.method] as Handler;
      for (const key of ACTOR_KEYS) {
        const allowed = BASELINE_PERMISSIONS[RANK_OF[key]].includes(row.perm);
        const r = await call(handler, row.method, row.path, authed(actors[key].session, { origin: FRONTEND }));
        const expected = allowed ? 200 : 403;
        if (r.status !== expected) {
          failures.push(`${key} ${row.method} ${row.path} (${row.perm}): expected ${expected}, got ${describeResult(r)}`);
        } else if (!allowed && r.body.code !== "forbidden") {
          failures.push(`${key} ${row.method} ${row.path}: 403 without code=forbidden: ${r.text.slice(0, 120)}`);
        }
      }
    }
    expect(failures, failures.join("\n")).toEqual([]);
  });

  it("writes: 403 `forbidden` without the permission, a 4xx validation error (never 403/5xx) with it", async () => {
    const failures: string[] = [];
    for (const row of WRITES) {
      const handler = (await row.load())[row.method] as Handler;
      for (const key of ACTOR_KEYS) {
        const allowed = BASELINE_PERMISSIONS[RANK_OF[key]].includes(row.perm);
        const r = await call(
          handler,
          row.method,
          row.path,
          authed(actors[key].session, { origin: FRONTEND, body: {}, params: row.params }),
        );
        if (!allowed) {
          if (r.status !== 403 || r.body.code !== "forbidden") {
            failures.push(`${key} ${row.method} ${row.path} (${row.perm}) should be denied: ${describeResult(r)}`);
          }
        } else if (r.status < 400 || r.status >= 500 || r.status === 401 || r.status === 403) {
          failures.push(`${key} ${row.method} ${row.path} (${row.perm}) should pass the permission check: ${describeResult(r)}`);
        }
      }
    }
    expect(failures, failures.join("\n")).toEqual([]);
  });

  it("every denial is also CORS-readable by the frontend (the browser can show the real status)", async () => {
    const { GET } = await import("@/app/api/audit/route");
    const r = await call(GET, "GET", "/api/audit", authed(actors.junior.session, { origin: FRONTEND }));
    expect(r.status).toBe(403);
    expect(r.res.headers.get("access-control-allow-origin")).toBe(FRONTEND);
    expect(r.res.headers.get("access-control-allow-credentials")).toBe("true");
  });
});

describe.runIf(db.ready)("cross-user data access: records are 'mine' unless the caller manages records", () => {
  it("scopes /api/records and /api/staff-records to the caller; management ranks see everyone", async () => {
    const A = await seedActors("scope");
    const { GET: getRecords, POST: postRecord } = await import("@/app/api/records/route");
    const { GET: getStaffRecords, POST: postStaffRecord } = await import("@/app/api/staff-records/route");

    const w1 = await call(postRecord, "POST", "/api/records", authed(A.owner.session, {
      body: { staffId: A.junior.id, kind: "warning", severity: "verbal", title: "Late to shift", body: "details" },
    }));
    expect(w1.status, describeResult(w1)).toBe(201);
    const w2 = await call(postRecord, "POST", "/api/records", authed(A.senior.session, {
      body: { staffId: A.mod.id, kind: "warning", severity: "documented", title: "Missed handover", body: "details" },
    }));
    expect(w2.status, describeResult(w2)).toBe(201);
    const note = await call(postStaffRecord, "POST", "/api/staff-records", authed(A.senior.session, {
      body: {
        staffId: A.junior.id,
        type: "performance_improvement",
        severity: "low",
        title: "Coaching note",
        description: "Private coaching note.",
        occurredAt: new Date().toISOString(),
      },
    }));
    expect(note.status, describeResult(note)).toBe(201);

    // `GET /records` and `GET /staff-records` both answer with the contract
    // envelope `{records: [...]}` (see frontendcontract §5).
    const staffIds = (r: CallResult) => (r.body.records as { staffId: string }[]).map((i) => i.staffId);
    // The rows a junior mod is allowed to see are exactly their own warning.
    const juniorRows = (await call(getRecords, "GET", "/api/records", authed(A.junior.session))).body
      .records as Record<string, unknown>[];
    expect(juniorRows.map((r) => [r.kind, r.severity, r.title])).toEqual([["warning", "verbal", "Late to shift"]]);

    // Junior: only their own staff-visible warning.
    const junior = await call(getRecords, "GET", "/api/records", authed(A.junior.session));
    expect(junior.status).toBe(200);
    expect(staffIds(junior)).toEqual([A.junior.id]);
    // ... asking for someone else is refused, asking for themselves is fine.
    const peek = await call(getRecords, "GET", `/api/records?staffId=${A.mod.id}`, authed(A.junior.session));
    expect(peek.status).toBe(403);
    expect(peek.body.code).toBe("forbidden");
    const own = await call(getRecords, "GET", `/api/records?staffId=${A.junior.id}`, authed(A.junior.session));
    expect(own.status).toBe(200);
    expect(staffIds(own)).toEqual([A.junior.id]);

    // Moderator: only their own.
    const mod = await call(getRecords, "GET", "/api/records", authed(A.mod.session));
    expect(staffIds(mod)).toEqual([A.mod.id]);

    // Senior (view:records_private): the whole team, or one person.
    const all = await call(getRecords, "GET", "/api/records", authed(A.senior.session));
    expect(new Set(staffIds(all))).toEqual(new Set([A.junior.id, A.mod.id]));
    const one = await call(getRecords, "GET", `/api/records?staffId=${A.junior.id}`, authed(A.senior.session));
    expect(staffIds(one)).toEqual([A.junior.id]);

    // The internal store is the management surface: without `view:records_private`
    // there is no read of it at all (not even of one's own rows) — the rows a
    // junior mod IS entitled to are served by `GET /records`, asserted above.
    const store = await call(getStaffRecords, "GET", "/api/staff-records", authed(A.junior.session));
    expect(store.status).toBe(403);
    expect(store.body.code).toBe("forbidden");
    const storePeek = await call(getStaffRecords, "GET", `/api/staff-records?staffId=${A.mod.id}`, authed(A.junior.session));
    expect(storePeek.status).toBe(403);

    const seniorStore = await call(getStaffRecords, "GET", `/api/staff-records?staffId=${A.junior.id}`, authed(A.senior.session));
    expect(seniorStore.status, describeResult(seniorStore)).toBe(200);
    const seniorRows = seniorStore.body.records as { staffId: string; visibility?: string }[];
    expect(seniorRows.length).toBeGreaterThan(0);
    expect(seniorRows.every((i) => i.staffId === A.junior.id)).toBe(true);
    // Reads of the internal store are permission-scoped (rank ceilings apply to
    // the writes, which the hierarchy tests below assert).
    const seniorReadAdmin = await call(getStaffRecords, "GET", `/api/staff-records?staffId=${A.admin.id}`, authed(A.senior.session));
    expect(seniorReadAdmin.status, describeResult(seniorReadAdmin)).toBe(200);
    expect((seniorReadAdmin.body.records as unknown[]).length).toBe(0);
  });

  it("other 'own vs all' resources keep their scoping (evaluations, training, requests, activity)", async () => {
    const A = await seedActors("own");
    const { GET: evals } = await import("@/app/api/evaluations/route");
    const { GET: assignments } = await import("@/app/api/training/assignments/route");
    const { GET: activity } = await import("@/app/api/staff/activity/route");
    for (const [handler, path] of [
      [evals, "/api/evaluations"],
      [assignments, "/api/training/assignments"],
      [activity, "/api/staff/activity"],
    ] as const) {
      const denied = await call(handler as Handler, "GET", `${path}?staffId=${A.mod.id}`, authed(A.junior.session));
      expect(denied.status, path).toBe(403);
      const own = await call(handler as Handler, "GET", `${path}?staffId=${A.junior.id}`, authed(A.junior.session));
      expect(own.status, path).toBe(200);
      const managed = await call(handler as Handler, "GET", `${path}?staffId=${A.junior.id}`, authed(A.senior.session));
      expect(managed.status, path).toBe(200);
    }
  });

  it("another staff member's profile and effective permissions need the matching permission", async () => {
    const A = await seedActors("profile");
    const { GET: effective } = await import("@/app/api/permissions/effective/route");
    const { GET: getStaff } = await import("@/app/api/staff/[id]/route");

    // GET /permissions/effective is the AuthProvider gate and always describes the
    // SIGNED-IN actor (contract §5 row 13) — it takes no staffId, and refusing the
    // parameter is what stops a client from mistaking your own list for someone
    // else's.
    const mine = await call(effective, "GET", "/api/permissions/effective", authed(A.junior.session));
    expect(mine.status, describeResult(mine)).toBe(200);
    expect((mine.body.user as Record<string, unknown>).rank).toBe("junior_mod");
    expect(Array.isArray(mine.body.permissions)).toBe(true);
    expect(typeof mine.body.revision).toBe("string");
    expect(Array.isArray(mine.body.catalog)).toBe(true);
    const theirs = await call(effective, "GET", `/api/permissions/effective?staffId=${A.mod.id}`, authed(A.junior.session));
    expect(theirs.status, describeResult(theirs)).toBe(400);

    // Another member's record (which is where a rank can be read) needs view:staff.
    const peek = await call(getStaff, "GET", `/api/staff/${A.mod.id}`, authed(A.junior.session, { params: { id: A.mod.id } }));
    expect(peek.status).toBe(403);
    expect(peek.body.code).toBe("forbidden");
    const adminView = await call(getStaff, "GET", `/api/staff/${A.mod.id}`, authed(A.admin.session, { params: { id: A.mod.id } }));
    expect(adminView.status, describeResult(adminView)).toBe(200);
    expect((adminView.body.staff as Record<string, unknown>).rank).toBe("moderator");
    const missing = await call(getStaff, "GET", "/api/staff/staff_nope", authed(A.admin.session, { params: { id: "staff_nope" } }));
    expect(missing.status).toBe(404);
  });
});

describe.runIf(db.ready)("rank hierarchy: records and evaluations only about staff you outrank", () => {
  it("a senior mod cannot file records or evaluations about an admin, the owner, a peer or themselves", async () => {
    const A = await seedActors("hier");
    const { POST: warn } = await import("@/app/api/records/route");
    const { POST: staffRecord } = await import("@/app/api/staff-records/route");
    const { POST: evaluate } = await import("@/app/api/evaluations/route");

    const peer = await seedAccount({ username: "hier-peer", rank: "senior_mod" });
    const bodies = (staffId: string) => ({
      warn: { staffId, kind: "warning", severity: "verbal", title: "t", body: "details" },
      record: { staffId, type: "performance_improvement", occurredAt: new Date().toISOString(), severity: "low", title: "t", description: "internal note" },
      evaluation: { action: "assign", staffId, evaluatorId: A.senior.id, period: "Q4 2026" },
    });

    for (const target of [A.admin.id, A.owner.id, A.senior.id, peer.id]) {
      const b = bodies(target);
      const r1 = await call(warn, "POST", "/api/records", authed(A.senior.session, { body: b.warn }));
      const r2 = await call(staffRecord, "POST", "/api/staff-records", authed(A.senior.session, { body: b.record }));
      const r3 = await call(evaluate, "POST", "/api/evaluations", authed(A.senior.session, { body: b.evaluation }));
      for (const r of [r1, r2, r3]) {
        expect(r.status, describeResult(r)).toBe(403);
        expect(r.body.code).toBe("forbidden");
      }
    }

    // Downward is fine.
    for (const target of [A.mod.id, A.junior.id]) {
      const b = bodies(target);
      for (const [handler, path, body] of [
        [warn, "/api/records", b.warn],
        [staffRecord, "/api/staff-records", b.record],
        [evaluate, "/api/evaluations", b.evaluation],
      ] as const) {
        const r = await call(handler as Handler, "POST", path, authed(A.senior.session, { body }));
        expect(r.status, `${path} ${describeResult(r)}`).toBe(201);
      }
    }

    // Unknown staff id: 404, and nothing is created.
    const ghost = await call(warn, "POST", "/api/records", authed(A.senior.session, { body: bodies("staff_ghost").warn }));
    expect(ghost.status).toBe(404);
  });

  it("an admin outranks a senior; the owner outranks an admin; nobody outranks the owner", async () => {
    const A = await seedActors("hier2");
    const { POST: warn } = await import("@/app/api/records/route");
    const body = (staffId: string) => ({ staffId, kind: "warning", severity: "verbal", title: "t", body: "details" });
    const adminOnSenior = await call(warn, "POST", "/api/records", authed(A.admin.session, { body: body(A.senior.id) }));
    expect(adminOnSenior.status, describeResult(adminOnSenior)).toBe(201);
    const adminOnAdmin = await call(warn, "POST", "/api/records", authed(A.admin.session, { body: body(A.admin.id) }));
    expect(adminOnAdmin.status).toBe(403);
    const ownerOnAdmin = await call(warn, "POST", "/api/records", authed(A.owner.session, { body: body(A.admin.id) }));
    expect(ownerOnAdmin.status, describeResult(ownerOnAdmin)).toBe(201);
    const ownerOnOwner = await call(warn, "POST", "/api/records", authed(A.owner.session, { body: body(A.owner.id) }));
    expect(ownerOnOwner.status).toBe(403);
  });
});

describe.runIf(db.ready)("administration: ceilings, self-protection and escalation", () => {
  it("rank and status changes respect the actor's own rank; nobody administers themselves", async () => {
    const A = await seedActors("adm");
    const { PATCH: administer } = await import("@/app/api/staff/administration/route");
    const target = await seedAccount({ username: "adm-target", rank: "moderator" });

    const patch = (actor: { session: Actors["owner"]["session"] }, body: Record<string, unknown>) =>
      call(administer, "PATCH", "/api/staff/administration", authed(actor.session, { origin: FRONTEND, body }));

    // Senior mods have no staff-management permission at all.
    expect((await patch(A.senior, { staffId: target.id, rank: "junior_mod" })).status).toBe(403);
    // An admin cannot promote to (or above) their own rank ...
    expect((await patch(A.admin, { staffId: target.id, rank: "admin" })).status).toBe(403);
    expect((await patch(A.admin, { staffId: target.id, rank: "owner" })).status).toBe(403);
    // ... nor touch a peer or the owner, nor themselves.
    expect((await patch(A.admin, { staffId: A.owner.id, rank: "junior_mod" })).status).toBe(403);
    expect((await patch(A.admin, { staffId: A.admin.id, standing: "good", reason: "x" })).status).toBe(403);
    // Standing/status changes demand a reason.
    expect((await patch(A.admin, { staffId: target.id, standing: "monitoring" })).status).toBe(400);
    // Below the ceiling it works, and persists.
    const ok = await patch(A.admin, { staffId: target.id, rank: "senior_mod" });
    expect(ok.status, describeResult(ok)).toBe(200);
    expect((ok.body.staff as Record<string, unknown>).rank).toBe("senior_mod");
    const { GET: getStaff } = await import("@/app/api/staff/[id]/route");
    const reread = await call(getStaff, "GET", `/api/staff/${target.id}`, authed(A.admin.session, { params: { id: target.id } }));
    expect((reread.body.staff as Record<string, unknown>).rank).toBe("senior_mod");
  });

  it("a user-scoped permission override can grant a permission but never an owner-only one", async () => {
    const A = await seedActors("ovr");
    const { PUT: setOverride, GET: getOverrides } = await import("@/app/api/permissions/route");
    const { GET: audit } = await import("@/app/api/audit/route");

    // Every override write is guarded by If-Match on the permission revision.
    const revision = async () => {
      const snap = await call(getOverrides, "GET", "/api/permissions", authed(A.owner.session));
      expect(snap.status, describeResult(snap)).toBe(200);
      return snap.body.revision as string;
    };

    // Junior cannot read the audit log ...
    expect((await call(audit, "GET", "/api/audit", authed(A.junior.session))).status).toBe(403);
    // ... only the owner can delegate, and it takes effect on the next request.
    // Without If-Match the write is refused outright (428), so a stale override
    // list can never silently overwrite a newer one.
    const noMatch = await call(setOverride, "PUT", "/api/permissions", authed(A.owner.session, {
      body: { scope: "user", subject: A.junior.id, permission: "view:audit", effect: "allow" },
    }));
    expect(noMatch.status, describeResult(noMatch)).toBe(428);

    const grant = await call(setOverride, "PUT", "/api/permissions", authed(A.owner.session, {
      body: { scope: "user", subject: A.junior.id, permission: "view:audit", effect: "allow" },
      headers: { "If-Match": await revision() },
    }));
    expect(grant.status, describeResult(grant)).toBe(200);
    expect((grant.body.overrides as Record<string, unknown>[]).length).toBe(1);
    expect(typeof grant.body.revision).toBe("string");
    expect((await call(audit, "GET", "/api/audit", authed(A.junior.session))).status).toBe(200);

    // Owner-only permissions can never be delegated, to anyone.
    for (const permission of ["manage:permissions", "manage:admins", "manage:portal", "manage:teams"]) {
      const r = await call(setOverride, "PUT", "/api/permissions", authed(A.owner.session, {
        body: { scope: "user", subject: A.junior.id, permission, effect: "allow" },
        headers: { "If-Match": await revision() },
      }));
      expect(r.status, permission).toBe(403);
    }
    // An admin cannot manage overrides at all.
    const byAdmin = await call(setOverride, "PUT", "/api/permissions", authed(A.admin.session, {
      body: { scope: "user", subject: A.junior.id, permission: "view:audit", effect: "allow" },
    }));
    expect(byAdmin.status).toBe(403);
    // A deny wins over the baseline.
    const deny = await call(setOverride, "PUT", "/api/permissions", authed(A.owner.session, {
      body: { scope: "user", subject: A.mod.id, permission: "view:documents", effect: "deny" },
      headers: { "If-Match": await revision() },
    }));
    expect(deny.status, describeResult(deny)).toBe(200);
    const { GET: documents } = await import("@/app/api/documents/route");
    expect((await call(documents, "GET", "/api/documents", authed(A.mod.session))).status).toBe(403);
    // Overrides must point at a real account / a known rank / a known permission.
    for (const body of [
      { scope: "user", subject: "staff_ghost", permission: "view:audit", effect: "allow" },
      { scope: "rank", subject: "demigod", permission: "view:audit", effect: "allow" },
      { scope: "user", subject: A.junior.id, permission: "view:everything", effect: "allow" },
    ]) {
      const r = await call(setOverride, "PUT", "/api/permissions", authed(A.owner.session, {
        body,
        headers: { "If-Match": await revision() },
      }));
      expect([400, 404], JSON.stringify(body)).toContain(r.status);
    }
  });
});

describe.runIf(db.ready)("account lifecycle", () => {
  it("a temporary password gates the whole portal until it is changed", async () => {
    await seedAccount({ username: "temp-pw", rank: "moderator", mustChangePassword: true });
    const s = await loginAs("temp-pw");
    expect(s.status).toBe(200);
    expect(s.body.mustChangePassword).toBe(true);

    const { GET: staff } = await import("@/app/api/staff/route");
    const { GET: dashboard } = await import("@/app/api/dashboard/summary/route");
    for (const [handler, path] of [[staff, "/api/staff"], [dashboard, "/api/dashboard/summary"]] as const) {
      const r = await call(handler as Handler, "GET", path, authed(s, { origin: FRONTEND }));
      expect(r.status, path).toBe(403);
      expect(r.body.code).toBe("password_change_required");
    }
    // The session probe still works (it tells the frontend what to do) ...
    const { GET: session } = await import("@/app/api/auth/session/route");
    const me = await call(session, "GET", "/api/auth/session", authed(s));
    expect(me.status).toBe(200);
    expect(me.body.mustChangePassword).toBe(true);
    // ... and changing the password lifts the gate on a fresh session.
    const { POST: changePassword } = await import("@/app/api/auth/password/route");
    const changed = await call(changePassword, "POST", "/api/auth/password", authed(s, {
      origin: FRONTEND,
      body: { currentPassword: PASSWORD, newPassword: "a-brand-new-password-98" },
    }));
    expect(changed.status, describeResult(changed)).toBe(200);
    const again = await loginAs("temp-pw", "a-brand-new-password-98");
    expect(again.status).toBe(200);
    expect(again.body.mustChangePassword).toBe(false);
    const ok = await call(staff, "GET", "/api/staff", authed(again));
    expect(ok.status).toBe(200);
  });

  it("terminating an account revokes its live sessions at once and blocks login", async () => {
    const A = await seedActors("susp");
    const victim = await seedAccount({ username: "susp-victim", rank: "moderator" });
    const live = await loginAs("susp-victim");
    const { GET: staff } = await import("@/app/api/staff/route");
    expect((await call(staff, "GET", "/api/staff", authed(live))).status).toBe(200);

    // `action:"remove"` is this API's off-boarding write: it sets
    // status=terminated, bumps tokenVersion and revokes every session — all in
    // one transaction, which is why the live credentials die with it.
    const { PATCH: administer } = await import("@/app/api/staff/administration/route");
    const denied = await call(administer, "PATCH", "/api/staff/administration", authed(A.admin.session, {
      body: { staffId: victim.id, action: "remove", note: "Pending review" },
    }));
    expect(denied.status).toBe(403);
    const { GET, PUT } = await import("@/app/api/permissions/route");
    const snap = await call(GET, "GET", "/api/permissions", authed(A.owner.session));
    const grant = await call(PUT, "PUT", "/api/permissions", authed(A.owner.session, {
      headers: { "If-Match": String(snap.body.revision) },
      body: { scope: "user", target: A.admin.id, permission: "manage:staff_termination", effect: "allow" },
    }));
    expect(grant.status).toBe(200);
    const suspend = await call(administer, "PATCH", "/api/staff/administration", authed(A.admin.session, {
      body: { staffId: victim.id, action: "remove", note: "Pending review" },
    }));
    expect(suspend.status, describeResult(suspend)).toBe(200);
    expect(suspend.body.ok).toBe(true);

    // The cookie jar, the Bearer token and a re-use of both are all dead now.
    const viaCookie = await call(staff, "GET", "/api/staff", authed(live));
    expect(viaCookie.status).toBe(401);
    const viaBearer = await call(staff, "GET", "/api/staff", { bearer: live.token });
    expect(viaBearer.status).toBe(401);
    const { GET: session } = await import("@/app/api/auth/session/route");
    expect((await call(session, "GET", "/api/auth/session", { cookies: live.cookies })).body.authenticated).toBe(false);
    // A correct password no longer logs in: the account state answers first.
    const relogin = await loginAs("susp-victim");
    expect(relogin.status).toBe(401);
    expect(relogin.body.code).toBe("account_terminated");
    // A suspended (but not terminated) account is refused the same way, with the
    // `account_disabled` code the frontend renders as a blocked screen.
    await seedAccount({ username: "susp-paused", rank: "moderator", status: "suspended" });
    const paused = await loginAs("susp-paused");
    expect(paused.status).toBe(401);
    expect(paused.body.code).toBe("account_disabled");
    // A wrong password stays indistinguishable from any other failure.
    const wrong = await loginAs("susp-victim", "not-the-password-0");
    expect(wrong.status).toBe(401);
  });
});
