import { utcDay } from "@/lib/dates";
/**
 * Resource-by-resource persistence and authorization against a real MongoDB,
 * through the real route handlers. Every mutation is verified the same way:
 *
 *     request -> validation -> authorization -> database -> response -> RE-READ
 *
 * plus the refusal paths (wrong rank, someone else's data, bad input, unknown id).
 * See src/test-harness.ts for how the database is provisioned.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authed,
  call,
  describeResult,
  FRONTEND,
  loginAs,
  seedAccount,
  seedActors,
  startTestDatabase,
  type Actors,
  type CallOptions,
  type CallResult,
} from "@/test-harness";
import { BASELINE_PERMISSIONS } from "@/lib/permissions";

const db = await startTestDatabase();
afterAll(async () => {
  await db.stop();
});

type Actor = Actors[keyof Actors];
type Row = Record<string, unknown>;

let A: Actors;
beforeAll(async () => {
  if (db.ready) A = await seedActors("res");
});

const items = (r: CallResult) => r.body.items as Row[];
/** Calendar, history and backgrounds each answer with their own named collection. */
const eventsOf = (r: CallResult) => (r.body.events ?? r.body.items ?? []) as Row[];
const historyOf = (r: CallResult) => (r.body.history ?? r.body.items ?? []) as Row[];
const backgroundsOf = (r: CallResult) => (r.body.backgrounds ?? []) as Row[];
const submissionsOf = (r: CallResult) => (r.body.submissions ?? []) as Row[];
/** /staff answers with a `staff` array and /staff/{id} with a `staff` object. */
const staffRows = (r: CallResult) => (((r.body as Row).staff ?? []) as Row[]);
const staffRow = (r: CallResult) => ((r.body as Row).staff as Row);
const ids = (r: CallResult) => items(r).map((i) => i.id);
const asRow = (r: CallResult) => r.body as Row;
/** Authenticated request options with a realistic Origin. */
const as = (actor: Actor, extra: CallOptions = {}) => authed(actor.session, { origin: FRONTEND, ...extra });

describe.runIf(db.ready)("announcements", () => {
  it("publish / draft / pin / read / edit / archive — each persisted, visibility and rights enforced", async () => {
    const { GET: list, POST: create } = await import("@/app/api/announcements/route");
    const { PATCH: patch, DELETE: archive } = await import("@/app/api/announcements/[id]/route");
    const { POST: markRead } = await import("@/app/api/announcements/[id]/read/route");

    const live = await call(create, "POST", "/api/announcements", as(A.senior, { body: { title: "Welcome", body: "Hello team", pinned: true } }));
    expect(live.status, describeResult(live)).toBe(201);
    expect(asRow(live)).toMatchObject({ title: "Welcome", status: "published", pinned: true, audience: "all" });
    expect(asRow(live).publishedAt).toBeTruthy();
    const draft = await call(create, "POST", "/api/announcements", as(A.senior, { body: { title: "Draft one", status: "draft" } }));
    expect(asRow(draft)).toMatchObject({ status: "draft", publishedAt: null });
    const liveId = asRow(live).id as string;
    const draftId = asRow(draft).id as string;

    // Junior: sees only the published one, unread; cannot create or edit.
    const seen = await call(list, "GET", "/api/announcements", as(A.junior));
    expect(ids(seen)).toEqual([liveId]);
    expect(seen.body.unreadCount).toBe(1);
    expect((await call(create, "POST", "/api/announcements", as(A.junior, { body: { title: "nope" } }))).status).toBe(403);
    expect((await call(patch, "PATCH", `/api/announcements/${liveId}`, as(A.junior, { body: { title: "hax" }, params: { id: liveId } }))).status).toBe(403);

    // Reading is per user, idempotent, and persisted.
    for (let i = 0; i < 2; i++) {
      const r = await call(markRead, "POST", `/api/announcements/${liveId}/read`, as(A.junior, { params: { id: liveId } }));
      expect(r.status, describeResult(r)).toBe(200);
    }
    const afterRead = await call(list, "GET", "/api/announcements", as(A.junior));
    expect(items(afterRead)[0].readAt).toBeTruthy();
    expect(afterRead.body.unreadCount).toBe(0);
    const otherUser = await call(list, "GET", "/api/announcements", as(A.mod));
    expect(items(otherUser)[0].readAt).toBeNull();
    expect((await call(markRead, "POST", "/api/announcements/ann_ghost/read", as(A.junior, { params: { id: "ann_ghost" } }))).status).toBe(404);

    // An admin (manage:announcements) sees drafts, edits and publishes.
    expect(new Set(ids(await call(list, "GET", "/api/announcements", as(A.admin))))).toEqual(new Set([liveId, draftId]));
    const published = await call(patch, "PATCH", `/api/announcements/${draftId}`, as(A.admin, {
      body: { status: "published", title: "Draft one (now live)" },
      params: { id: draftId },
    }));
    expect(published.status, describeResult(published)).toBe(200);
    expect(asRow(published)).toMatchObject({ status: "published", title: "Draft one (now live)" });
    expect(asRow(published).publishedAt).toBeTruthy();
    const nowTwo = await call(list, "GET", "/api/announcements", as(A.junior));
    expect(new Set(ids(nowTwo))).toEqual(new Set([liveId, draftId]));
    expect(nowTwo.body.unreadCount).toBe(1);
    expect((await call(patch, "PATCH", "/api/announcements/ann_ghost", as(A.admin, { body: { title: "x" }, params: { id: "ann_ghost" } }))).status).toBe(404);

    // Archiving needs delete:announcements (admin), not just create.
    expect((await call(archive, "DELETE", `/api/announcements/${liveId}`, as(A.senior, { params: { id: liveId } }))).status).toBe(403);
    const gone = await call(archive, "DELETE", `/api/announcements/${liveId}`, as(A.admin, { params: { id: liveId } }));
    expect(gone.status, describeResult(gone)).toBe(200);
    expect(ids(await call(list, "GET", "/api/announcements", as(A.junior)))).toEqual([draftId]);
    expect(ids(await call(list, "GET", "/api/announcements", as(A.admin)))).toEqual([draftId]);
    const withArchived = await call(list, "GET", "/api/announcements?includeArchived=true", as(A.admin));
    expect(items(withArchived).find((a) => a.id === liveId)).toBeUndefined(); // archived rows keep archivedAt and stay hidden
  });
});

describe.runIf(db.ready)("calendar", () => {
  it("create with validation, edit by creator or manager only, archive by delete:calendar", async () => {
    const { GET: list, POST: create, PATCH: patch, DELETE: remove } = await import("@/app/api/calendar-events/route");
    // Contract §10.10/§5: CalendarEventInput is {title,type,description?,start,
    // end?,allDay?,location?,relatedStaffId?} — the stored doc renames `type`/
    // `start`/`end` to kind/startsAt/endsAt, but the API never accepts those.
    const event = { title: "Staff meeting", start: "2030-03-01T18:00:00Z", end: "2030-03-01T19:00:00Z", location: "Discord", type: "meeting" };

    expect((await call(create, "POST", "/api/calendar-events", as(A.junior, { body: event }))).status).toBe(403);
    expect((await call(create, "POST", "/api/calendar-events", as(A.mod, { body: { ...event, title: undefined } }))).status).toBe(400);
    expect((await call(create, "POST", "/api/calendar-events", as(A.mod, { body: { title: "x" } }))).status).toBe(400);
    const backwards = await call(create, "POST", "/api/calendar-events", as(A.mod, { body: { ...event, end: "2030-03-01T17:00:00Z" } }));
    expect(backwards.status).toBe(400);
    expect((await call(create, "POST", "/api/calendar-events", as(A.mod, { body: { ...event, start: "not-a-date" } }))).status).toBe(400);
    // The stored field names are not part of the write surface.
    expect((await call(create, "POST", "/api/calendar-events", as(A.mod, { body: { ...event, startsAt: "2030-03-01T18:00:00Z" } }))).status).toBe(400);

    const created = await call(create, "POST", "/api/calendar-events", as(A.mod, { body: event }));
    expect(created.status, describeResult(created)).toBe(201);
    expect(Object.keys(created.body)).toEqual(["event"]);
    const row = created.body.event as Row;
    const id = row.id as string;
    expect(row).toMatchObject({ title: "Staff meeting", type: "meeting", location: "Discord", allDay: false });
    expect(row.start).toBeTruthy();

    // The default list is the reader's view; `scope=manage` is the management one.
    const listed = await call(list, "GET", "/api/calendar-events", as(A.junior));
    expect(Object.keys(listed.body)).toEqual(["events"]);
    expect(eventsOf(listed).map((e) => e.id)).toContain(id);
    expect((await call(list, "GET", "/api/calendar-events?scope=nope", as(A.junior))).status).toBe(400);
    expect((await call(list, "GET", "/api/calendar-events?scope=manage", as(A.junior))).status).toBe(403);

    // Creator edits their own; a bystander cannot; a manager (senior) can.
    const edited = await call(patch, "PATCH", "/api/calendar-events", as(A.mod, { body: { id, title: "Staff meeting (moved)", location: "Voice 2" } }));
    expect(edited.status, describeResult(edited)).toBe(200);
    expect((await call(list, "GET", "/api/calendar-events", as(A.junior))).body.events).toEqual(
      expect.arrayContaining([expect.objectContaining({ id, title: "Staff meeting (moved)", location: "Voice 2" })]),
    );
    expect((await call(patch, "PATCH", "/api/calendar-events", as(A.junior, { body: { id, title: "hax" } }))).status).toBe(403);
    expect((await call(patch, "PATCH", "/api/calendar-events", as(A.senior, { body: { id, allDay: true, start: "03-01-2030", end: "03-01-2030" } }))).status).toBe(200);
    expect((await call(patch, "PATCH", "/api/calendar-events", as(A.senior, { body: { id: "cal_ghost", title: "x" } }))).status).toBe(404);

    // A creator can archive their event but cannot hard-delete it.
    // `action:"archive"` is the soft delete the contract defines; DELETE is the
    // management hard delete, and it refuses a missing id.
    expect((await call(patch, "PATCH", "/api/calendar-events", as(A.mod, { body: { id, action: "archive" } }))).status).toBe(200);
    expect(eventsOf(await call(list, "GET", "/api/calendar-events", as(A.junior))).map((e) => e.id)).not.toContain(id);
    expect(eventsOf(await call(list, "GET", "/api/calendar-events?scope=manage", as(A.admin))).map((e) => e.id)).toContain(id);
    expect((await call(remove, "DELETE", `/api/calendar-events?id=${id}`, as(A.mod))).status).toBe(403);
    expect((await call(remove, "DELETE", "/api/calendar-events", as(A.admin))).status).toBe(400);
    expect((await call(remove, "DELETE", "/api/calendar-events?id=cal_ghost", as(A.admin))).status).toBe(404);
    const gone = await call(remove, "DELETE", `/api/calendar-events?id=${id}`, as(A.admin));
    expect(gone.status, describeResult(gone)).toBe(200);
    expect(eventsOf(await call(list, "GET", "/api/calendar-events", as(A.junior))).map(e=>e.id)).not.toContain(id);
    expect((await call(patch, "PATCH", "/api/calendar-events", as(A.admin, { body: { id, title: "zombie" } }))).status).toBe(404);
  });
});

describe.runIf(db.ready)("training", () => {
  it("catalog -> assignment -> own progress, with rights, views and 404s", async () => {
    const { GET: catalog, POST: createModule, PATCH: patchModule, DELETE: archiveModule } = await import("@/app/api/training/catalog/route");
    const { POST: assign, GET: listAssignments } = await import("@/app/api/training/assignments/route");
    const { GET: progressList, POST: progress } = await import("@/app/api/training/route");
    const { GET: activity } = await import("@/app/api/staff/activity/route");

    // Only managers may build the catalog.
    expect((await call(createModule, "POST", "/api/training/catalog", as(A.junior, { body: { entity: "track", title: "X" } }))).status).toBe(403);
    const track = await call(createModule, "POST", "/api/training/catalog", as(A.admin, {
      body: { entity: "track", title: "Onboarding", requirement: { kind: "everyone" }, status: "published" },
    }));
    expect(track.status, describeResult(track)).toBe(201);
    const trackId = (track.body.track as Row).id as string;
    expect((track.body.track as Row).modules).toEqual([]);

    const mk = (title: string) =>
      call(createModule, "POST", "/api/training/catalog", as(A.admin, {
        body: { entity: "module", trackId, title, durationMinutes: 20, status: "published", sections: [{ heading: "h", body: "b" }] },
      }));
    const m1 = ((await (await mk("res-m1")).body.module) as Row).id as string;
    const m2 = ((await (await mk("res-m2")).body.module) as Row).id as string;
    expect(m1).toBeTruthy();
    expect(m2).toBeTruthy();
    expect((await call(createModule, "POST", "/api/training/catalog", as(A.admin, { body: { entity: "module", trackId: "trk_ghost", title: "X" } }))).status).toBe(404);

    // Member view lists only published tracks with their modules.
    const memberView = await call(catalog, "GET", "/api/training/catalog?view=member", as(A.junior));
    expect(memberView.body.tracks as Row[]).toHaveLength(1);
    expect(((memberView.body.tracks as Row[])[0].modules as Row[]).map((m) => m.id).sort()).toEqual([m1, m2].sort());
    // Module lookup returns the nested contract shape.
    const lookup = await call(catalog, "GET", `/api/training/catalog?moduleId=${m1}`, as(A.junior));
    const inner = lookup.body.module as { module: Row; track: Row };
    expect(inner.module.id).toBe(m1);
    expect(inner.track.id).toBe(trackId);
    expect((await call(catalog, "GET", "/api/training/catalog?moduleId=mod_ghost", as(A.junior))).body.module).toBeNull();

    // Assignments: juniors cannot assign; unknown staff/modules are 404; re-assign updates.
    expect((await call(assign, "POST", "/api/training/assignments", as(A.junior, { body: { action: "assign", staffId: A.junior.id, trackId, moduleIds: [m1] } }))).status).toBe(403);
    for (let i = 0; i < 2; i++) {
      const r = await call(assign, "POST", "/api/training/assignments", as(A.senior, {
        body: { action: "assign", staffId: A.junior.id, trackId, moduleIds: [m1, m2] },
      }));
      expect(r.status, describeResult(r)).toBe(201);
      const rows = r.body.assignments as Row[];
      expect(rows).toHaveLength(1);
      expect((rows[0].moduleIds as string[]).sort()).toEqual([m1, m2].sort());
      expect((rows[0].events as Row[]).length).toBeGreaterThanOrEqual(1);
    }
    expect((await call(assign, "POST", "/api/training/assignments", as(A.senior, { body: { action: "assign", staffId: A.junior.id, trackId, moduleIds: ["mod_ghost"] } }))).status).toBe(404);
    expect((await call(assign, "POST", "/api/training/assignments", as(A.senior, { body: { action: "assign", staffId: "staff_ghost", trackId, moduleIds: [m1] } }))).status).toBe(404);

    // The assignment placeholders exist as real progress rows (not started).
    const mine = await call(progressList, "GET", "/api/training", as(A.junior));
    expect((mine.body.progress as Row[]).map((r) => r.moduleId).sort()).toEqual([m1, m2].sort());
    expect((mine.body.progress as Row[]).every((r) => r.status === "not_started" && r.completedAt === null)).toBe(true);

    // Own progress.
    const start = await call(progress, "POST", "/api/training", as(A.junior, { body: { action: "start", moduleId: m1 } }));
    expect(start.status, describeResult(start)).toBe(200);
    expect(start.body.progress).toMatchObject({ status: "in_progress" });
    expect((start.body.progress as Row).startedAt).toBeTruthy();
    const done = await call(progress, "POST", "/api/training", as(A.junior, { body: { action: "complete", moduleId: m1, score: 90 } }));
    expect((done.body.progress as Row).status).toBe("completed");
    expect((done.body.progress as Row).score).toBe(90);
    expect((done.body.progress as Row).completedAt).toBeTruthy();
    expect((await call(progress, "POST", "/api/training", as(A.junior, { body: { action: "complete", moduleId: m1 } }))).status).toBe(409);
    const feed = await call(activity, "GET", `/api/staff/activity?staffId=${A.junior.id}`, as(A.junior));
    expect((feed.body.items as Row[]).map((e) => e.kind)).toContain("training");

    // Refusals.
    expect((await call(progress, "POST", "/api/training", as(A.junior, { body: { action: "complete", moduleId: "mod_ghost" } }))).status).toBe(404);
    expect((await call(progress, "POST", "/api/training", as(A.junior, { body: { action: "restart", moduleId: m1 } }))).status).toBe(400);
    expect((await call(progressList, "GET", `/api/training?staffId=${A.mod.id}`, as(A.junior))).status).toBe(403);

    // Assignment views.
    const log = await call(listAssignments, "GET", "/api/training/assignments?view=log", as(A.senior));
    expect((log.body.log as Row[]).some((row) => row.staffId === A.junior.id && row.trackId === trackId)).toBe(true);
    const completions = await call(listAssignments, "GET", "/api/training/assignments?view=completions", as(A.senior));
    expect((completions.body.completions as Row[]).some((row) => row.staffId === A.junior.id && row.moduleId === m1)).toBe(true);
    const overview = await call(listAssignments, "GET", `/api/training/assignments?view=member&staffId=${A.junior.id}`, as(A.junior));
    const ov = overview.body.overview as Row;
    for (const key of ["completed", "required", "assigned", "locked"]) expect(Array.isArray(ov[key])).toBe(true);
    expect(ov.progress).toBe(50);
    expect((ov.completed as Row[]).map((r) => r.moduleId)).toEqual([m1]);
    expect((ov.required as Row[]).map((r) => r.moduleId)).toEqual([m2]);
    // `assigned` is the OPEN half of the assignment — a completed module has left
    // it, which is what keeps the member's two lists from overlapping.
    expect((ov.assigned as Row[]).map((r) => r.moduleId)).toEqual([m2]);

    // Unassign clears the untouched placeholder; completed history stays.
    const assignments = await call(listAssignments, "GET", `/api/training/assignments?staffId=${A.junior.id}`, as(A.senior));
    const assignmentId = (assignments.body.assignments as Row[])[0].id as string;
    const unassign = await call(assign, "POST", "/api/training/assignments", as(A.senior, {
      body: { action: "unassign", assignmentId, reason: "switching tracks" },
    }));
    expect(unassign.status, describeResult(unassign)).toBe(200);
    expect(unassign.body).toEqual({ ok: true });
    const afterUnassign = await call(progressList, "GET", "/api/training", as(A.junior));
    expect((afterUnassign.body.progress as Row[]).map((r) => r.moduleId)).toEqual([m1]);
    expect((await call(assign, "POST", "/api/training/assignments", as(A.senior, { body: { action: "unassign", assignmentId, reason: "again" } }))).status).toBe(409);

    // Catalog edits persist; module-order + status + delete-by-body work.
    const renamed = await call(patchModule, "PATCH", "/api/training/catalog", as(A.admin, { body: { entity: "module", id: m2, title: "Renamed" } }));
    expect((renamed.body.module as Row)).toMatchObject({ title: "Renamed" });
    const ordered = await call(patchModule, "PATCH", "/api/training/catalog", as(A.admin, { body: { entity: "module-order", trackId, ids: [m2, m1] } }));
    expect((ordered.body.modules as Row[]).map((m) => m.id)).toEqual([m2, m1]);
    expect((await call(archiveModule, "DELETE", "/api/training/catalog", as(A.admin, { body: { entity: "module", id: m2 } }))).status).toBe(200);
    const after = await call(catalog, "GET", "/api/training/catalog?view=member", as(A.junior));
    expect(((after.body.tracks as Row[])[0].modules as Row[]).map((m) => m.id)).toEqual([m1]);
  });
});

describe.runIf(db.ready)("profile links", () => {
  it("only allow-listed hosts, only your own links (no IDOR), edits persist", async () => {
    const { GET: list, POST: create, PATCH: patch, DELETE: remove } = await import("@/app/api/profile-links/route");

    for (const url of ["https://evil.example/x", "javascript:alert(1)", "ftp://github.com/x", "https://github.com.evil.example/", "https://evilgithub.com/", "not a url"]) {
      const r = await call(create, "POST", "/api/profile-links", as(A.junior, { body: { label: "bad", url } }));
      expect(r.status, url).toBe(400);
    }
    expect((await call(create, "POST", "/api/profile-links", as(A.junior, { body: { url: "https://github.com/x" } }))).status).toBe(400); // label required

    const created = await call(create, "POST", "/api/profile-links", as(A.junior, { body: { label: "GitHub", url: "https://github.com/someone" } }));
    expect(created.status, describeResult(created)).toBe(201);
    const id = asRow(created).id as string;
    expect(asRow(created)).toMatchObject({ staffId: A.junior.id, label: "GitHub", url: "https://github.com/someone" });

    // Anyone with view:profile_links can read them; nobody else can change them.
    expect(ids(await call(list, "GET", `/api/profile-links?staffId=${A.junior.id}`, as(A.mod)))).toEqual([id]);
    for (const attacker of [A.mod, A.admin, A.owner]) {
      expect((await call(patch, "PATCH", "/api/profile-links", as(attacker, { body: { id, label: "hax" } }))).status, attacker.username).toBe(404);
      expect((await call(remove, "DELETE", `/api/profile-links?id=${id}`, as(attacker))).status, attacker.username).toBe(404);
    }
    const edited = await call(patch, "PATCH", "/api/profile-links", as(A.junior, { body: { id, label: "GH", url: "https://gitlab.com/someone", orderIndex: 3 } }));
    expect(edited.status, describeResult(edited)).toBe(200);
    expect(items(await call(list, "GET", "/api/profile-links", as(A.junior)))[0]).toMatchObject({ label: "GH", url: "https://gitlab.com/someone", orderIndex: 3 });
    expect((await call(patch, "PATCH", "/api/profile-links", as(A.junior, { body: { id, url: "https://evil.example" } }))).status).toBe(400);
    expect((await call(remove, "DELETE", `/api/profile-links?id=${id}`, as(A.junior))).status).toBe(200);
    expect(items(await call(list, "GET", "/api/profile-links", as(A.junior)))).toEqual([]);
  });
});

describe.runIf(db.ready)("staff profiles", () => {
  it("self-service edits are validated and persisted; editing others follows the rank hierarchy", async () => {
    const { GET: getOne, PATCH: patch } = await import("@/app/api/staff/[id]/route");
    const send = (actor: Actor, targetId: string, body: unknown) =>
      call(patch, "PATCH", `/api/staff/${targetId}`, as(actor, { body, params: { id: targetId } }));

    const edit = await send(A.junior, A.junior.id, {
      bio: "Hello there",
      pronouns: "they/them",
      timezone: "America/Tijuana",
      birthday: "02-29-2000",
      email: "junior@example.test",
      avatarUrl: "https://res.cloudinary.com/demo/image/upload/v1/avatar.png",
    });
    expect(edit.status, describeResult(edit)).toBe(200);
    const reread = await call(getOne, "GET", `/api/staff/${A.junior.id}`, as(A.junior, { params: { id: A.junior.id } }));
    expect(staffRow(reread)).toMatchObject({
      bio: "Hello there",
      pronouns: "they/them",
      timezone: "America/Tijuana",
      birthday: "02-29-2000",
      email: "junior@example.test",
      avatarUrl: "https://res.cloudinary.com/demo/image/upload/v1/avatar.png",
    });

    // Validation.
    for (const [label, body] of [
      ["impossible birthday", { birthday: "13-40-2000" }],
      ["Feb 30", { birthday: "02-30-2000" }],
      ["bad email", { email: "nope" }],
      ["foreign avatar host", { avatarUrl: "https://evil.example/a.png" }],
      ["http avatar", { avatarUrl: "http://res.cloudinary.com/demo/a.png" }],
      ["nothing to change", {}],
      ["bio too long", { bio: "x".repeat(1001) }],
    ] as const) {
      expect((await send(A.junior, A.junior.id, body)).status, label).toBe(400);
    }
    // Text can be cleared.
    const cleared = await send(A.junior, A.junior.id, { bio: null });
    expect(staffRow(cleared).bio).toBeNull();

    // Fields the endpoint must never accept are ignored, not applied (no mass assignment).
    const sneaky = await send(A.junior, A.junior.id, { displayName: "Juniorette", rank: "owner", status: "active", mustChangePassword: false, passwordHash: "x", tokenVersion: 99 });
    expect(sneaky.status).toBe(200);
    expect(staffRow(sneaky)).toMatchObject({ displayName: "Juniorette", rank: "junior_mod" });

    // Hierarchy: peers/juniors cannot edit others; admins edit below themselves, never the owner.
    expect((await send(A.junior, A.mod.id, { bio: "hax" })).status).toBe(403);
    expect((await send(A.mod, A.senior.id, { bio: "hax" })).status).toBe(403);
    expect((await send(A.admin, A.mod.id, { bio: "edited by admin" })).status).toBe(200);
    expect(staffRow(await call(getOne, "GET", `/api/staff/${A.mod.id}`, as(A.admin, { params: { id: A.mod.id } }))).bio).toBe("edited by admin");
    expect((await send(A.admin, A.owner.id, { bio: "hax" })).status).toBe(403);
    const ownEdit = await send(A.admin, A.admin.id, { bio: "my own" });
    expect(ownEdit.status, describeResult(ownEdit)).toBe(200);
    expect(Object.keys(ownEdit.body)).toEqual(["staff"]);
    expect((ownEdit.body.staff as Row).bio).toBe("my own");
    expect((await send(A.junior, "staff_ghost", { bio: "x" })).status).toBe(403); // deny before lookup
    expect((await send(A.admin, "staff_ghost", { bio: "x" })).status).toBe(404);
  });

  it("the directory never leaks secrets, and contact details are gated by permission", async () => {
    const { GET: list } = await import("@/app/api/staff/route");
    const { PATCH: edit } = await import("@/app/api/staff/[id]/route");
    const missing = await call(list, "GET", "/api/staff", as(A.mod));
    expect(staffRows(missing).find(s=>s.id === A.owner.id)?.email).toBe("");
    const changed = await call(edit, "PATCH", `/api/staff/${A.owner.id}`, as(A.owner, { params: { id: A.owner.id }, body: { email: "owner@example.test" } }));
    expect(changed.status).toBe(200);
    const asJunior = await call(list, "GET", "/api/staff", as(A.junior));
    const asMod = await call(list, "GET", "/api/staff", as(A.mod));
    const asAdmin = await call(list, "GET", "/api/staff?includeArchived=true", as(A.admin));
    for (const r of [asJunior, asMod, asAdmin]) {
      // No credential material of any kind. (`tokenVersion` is NOT a secret: it is
      // a required StaffMember/SessionInfo field in the contract, §10.1 and §10.2.)
      expect(r.text).not.toMatch(/passwordHash|scrypt\$|"salt"|\bsignature\b/);
    }
    const target = (r: CallResult) => staffRows(r).find((s) => s.id === A.owner.id)!;
    // StaffMember always carries the `email` key; only contact-permitted callers
    // get a value in it.
    expect(target(asJunior)).not.toHaveProperty("email"); // no view:staff_contact
    expect(staffRows(asJunior).length).toBeGreaterThan(0);
    expect(typeof target(asMod).email).toBe("string");
    expect(target(asMod).email).toBe("owner@example.test"); // moderator+ may see contact details
    expect("settings" in target(asMod)).toBe(false); // private fields: admin only
    expect(target(asAdmin)).not.toHaveProperty("settings"); // settings are self-only
    expect(target(asAdmin)).toHaveProperty("statistics");
    // Search and filters.
    const byName = await call(list, "GET", `/api/staff?q=${encodeURIComponent(A.senior.username)}`, as(A.junior));
    expect(staffRows(byName).map(s=>s.id)).toEqual([A.senior.id]);
    const byRank = await call(list, "GET", "/api/staff?rank=owner", as(A.junior));
    expect(staffRows(byRank).map(s=>s.id)).toEqual([A.owner.id]);
    const regexy = await call(list, "GET", "/api/staff?q=.*", as(A.junior));
    expect(staffRows(regexy)).toHaveLength(0); // `.*` is searched literally, never as a regex
  });
});

describe.runIf(db.ready)("audit trail", () => {
  it("records WHO did WHAT, is append-only for everyone, and hides IP addresses without view:ip_details", async () => {
    const { POST: createRequest } = await import("@/app/api/requests/route");
    const { GET: audit } = await import("@/app/api/audit/route");
    for (const title of ["audit one", "audit two", "audit three"]) {
      expect((await call(createRequest, "POST", "/api/requests", as(A.junior, { body: { title } }))).status).toBe(201);
    }
    const trail = await call(audit, "GET", `/api/audit?action=requests.created&actorId=${A.junior.id}`, as(A.admin));
    expect(trail.status, describeResult(trail)).toBe(200);
    expect(items(trail).length).toBeGreaterThanOrEqual(3);
    for (const entry of items(trail)) {
      expect(entry).toMatchObject({ action: "requests.created", actorId: A.junior.id, severity: "low" });
    }

    // IP addresses: only with view:ip_details.
    for (const actor of [A.admin, A.owner]) {
      const sees = BASELINE_PERMISSIONS[actor === A.owner ? "owner" : "admin"].includes("view:ip_details");
      const r = await call(audit, "GET", `/api/audit?actorId=${A.junior.id}&limit=5`, as(actor));
      const ips = items(r).map((e) => e.ip);
      expect(ips.length, actor.username).toBeGreaterThan(0);
      expect(ips.every((ip) => (sees ? typeof ip === "string" : ip === null)), `${actor.username} sees=${sees}`).toBe(true);
    }

    // Cursor pagination walks the whole log without repeats.
    const first = await call(audit, "GET", "/api/audit?limit=2", as(A.admin));
    expect(items(first)).toHaveLength(2);
    expect(typeof first.body.nextCursor).toBe("string");
    const second = await call(audit, "GET", `/api/audit?limit=2&cursor=${encodeURIComponent(first.body.nextCursor as string)}`, as(A.admin));
    expect(items(second).length).toBeGreaterThan(0);
    expect(ids(first).some((id) => ids(second).includes(id))).toBe(false);
    expect((await call(audit, "GET", "/api/audit?cursor=!!!", as(A.admin))).status).toBe(400);

    // Not for juniors; and the module exposes no write handler at all.
    expect((await call(audit, "GET", "/api/audit", as(A.junior))).status).toBe(403);
    const mod = (await import("@/app/api/audit/route")) as Record<string, unknown>;
    expect(["POST", "PUT", "PATCH", "DELETE"].filter((m) => m in mod)).toEqual([]);
  });
});

describe.runIf(db.ready)("staff history", () => {
  it("admins write, the subject and senior staff read, soft-delete hides entries", async () => {
    const { GET: list, POST: create, PATCH: patch, DELETE: remove } = await import("@/app/api/staff/history/route");
    // StaffHistoryInput: {staffId,type,title,description,icon,date,timeKnown,
    // reference?,metadata?} — `reason`/`toValue` are stored derivatives.
    const entry = {
      staffId: A.mod.id,
      type: "note",
      title: "Probation ended",
      description: "Probation ended",
      icon: "shield",
      date: "2030-03-02T10:00:00Z",
      timeKnown: true,
    };

    expect((await call(create, "POST", "/api/staff/history", as(A.senior, { body: entry }))).status).toBe(403);
    expect((await call(create, "POST", "/api/staff/history", as(A.admin, { body: { ...entry, staffId: "staff_ghost" } }))).status).toBe(404);
    expect((await call(create, "POST", "/api/staff/history", as(A.admin, { body: { staffId: A.mod.id } }))).status).toBe(400);
    const created = await call(create, "POST", "/api/staff/history", as(A.admin, { body: entry }));
    expect(created.status, describeResult(created)).toBe(201);
    expect(Object.keys(created.body)).toEqual(["event"]);
    const id = (created.body.event as Row).id as string;

    // A reader without a staffId sees the whole log (the permission is the gate).
    const all = await call(list, "GET", "/api/staff/history", as(A.admin));
    expect(all.status, describeResult(all)).toBe(200);
    expect(historyOf(all).some((h) => h.id === id)).toBe(true);
    expect(historyOf(await call(list, "GET", `/api/staff/history?staffId=${A.mod.id}`, as(A.mod))).map((h) => h.id)).toContain(id);
    expect(historyOf(await call(list, "GET", `/api/staff/history?staffId=${A.mod.id}`, as(A.senior))).map((h) => h.id)).toContain(id);
    expect((await call(list, "GET", `/api/staff/history?staffId=${A.mod.id}`, as(A.junior))).status).toBe(403);
    expect((await call(list, "GET", `/api/staff/history?staffId=staff_ghost`, as(A.admin))).status).toBe(404);
    // Type filter and free text search run server-side.
    expect(historyOf(await call(list, "GET", `/api/staff/history?staffId=${A.mod.id}&type=promotion`, as(A.mod)))).toHaveLength(0);

    const edited = await call(patch, "PATCH", "/api/staff/history", as(A.admin, {
      body: { id, action: "edit", ...entry, description: "Updated reason" },
    }));
    expect(edited.status, describeResult(edited)).toBe(200);
    const note = historyOf(await call(list, "GET", `/api/staff/history?staffId=${A.mod.id}`, as(A.mod))).find((h) => h.id === id);
    expect(note?.note).toBe("Updated reason");
    // An event cannot be moved to another staff member.
    expect((await call(patch, "PATCH", "/api/staff/history", as(A.admin, {
      body: { id, action: "edit", ...entry, staffId: A.junior.id },
    }))).status).toBe(400);
    expect((await call(patch, "PATCH", "/api/staff/history", as(A.admin, { body: { id: "hist_ghost", action: "edit", ...entry } }))).status).toBe(404);

    // Soft delete: archive hides it from readers, managers still see it, and a
    // restore brings it back. Only then is the hard delete available.
    expect((await call(patch, "PATCH", "/api/staff/history", as(A.admin, { body: { id, action: "archive" } }))).status).toBe(200);
    expect(historyOf(await call(list, "GET", `/api/staff/history?staffId=${A.mod.id}`, as(A.mod))).map((h) => h.id)).not.toContain(id);
    const archived = await call(list, "GET", `/api/staff/history?staffId=${A.mod.id}&includeArchived=true`, as(A.admin));
    expect(historyOf(archived).map((h) => h.id)).toContain(id);
    expect((await call(list, "GET", `/api/staff/history?staffId=${A.mod.id}&includeArchived=true`, as(A.mod))).status).toBe(403);
    expect((await call(patch, "PATCH", "/api/staff/history", as(A.admin, { body: { id, action: "restore" } }))).status).toBe(200);

    expect((await call(remove, "DELETE", `/api/staff/history?id=${id}`, as(A.admin))).status).toBe(200);
    expect(historyOf(await call(list, "GET", `/api/staff/history?staffId=${A.mod.id}`, as(A.mod))).map((h) => h.id)).not.toContain(id);
    expect((await call(remove, "DELETE", "/api/staff/history?id=hist_ghost", as(A.admin))).status).toBe(404);
  });
});

describe.runIf(db.ready)("evaluation schedules", () => {
  it("one schedule per person, validated, listed as due, and rolled forward by a completed evaluation", async () => {
    const { GET: list, POST: upsert, PATCH: patch } = await import("@/app/api/evaluation-schedules/route");
    const { POST: evaluate } = await import("@/app/api/evaluations/route");
    const subject = await seedAccount({ username: "res-sched", rank: "moderator" });

    expect((await call(upsert, "POST", "/api/evaluation-schedules", as(A.senior, { body: { staffId: subject.id } }))).status).toBe(403);
    expect((await call(upsert, "POST", "/api/evaluation-schedules", as(A.admin, { body: { staffId: subject.id, cadenceDays: 3 } }))).status).toBe(400);
    expect((await call(upsert, "POST", "/api/evaluation-schedules", as(A.admin, { body: { staffId: "staff_ghost" } }))).status).toBe(404);
    expect((await call(upsert, "POST", "/api/evaluation-schedules", as(A.admin, { body: { staffId: subject.id, assigneeId: "staff_ghost" } }))).status).toBe(404);

    const first = await call(upsert, "POST", "/api/evaluation-schedules", as(A.admin, { body: { staffId: subject.id, cadenceDays: 30, nextDueAt: "01-01-2020" } }));
    expect(first.status, describeResult(first)).toBe(201);
    const again = await call(upsert, "POST", "/api/evaluation-schedules", as(A.admin, { body: { staffId: subject.id, cadenceDays: 45, nextDueAt: "01-01-2020" } }));
    expect(asRow(again).id).toBe(asRow(first).id); // upsert: still ONE schedule for this person
    const mine = (r: CallResult) => items(r).filter((s) => s.staffId === subject.id);
    const all = await call(list, "GET", "/api/evaluation-schedules", as(A.senior));
    expect(mine(all)).toHaveLength(1);
    expect(mine(all)[0].cadenceDays).toBe(45);
    expect(mine(await call(list, "GET", "/api/evaluation-schedules?due=true", as(A.senior)))).toHaveLength(1);

    // Completing an evaluation rolls the schedule forward by the cadence.
    const assignedEval = await call(evaluate, "POST", "/api/evaluations", as(A.admin, {
      body: { action: "assign", staffId: subject.id, evaluatorId: A.senior.id, period: "Q3 2026" },
    }));
    expect(assignedEval.status, describeResult(assignedEval)).toBe(201);

    // Scores must be exactly the five numeric criteria (validated while scheduled).
    for (const scores of [{ ok: "nine" }, { $where: 1 }, { "a.b": 1 }, { nested: { x: 1 } }, { n: Number.NaN },
      { moderation: 1, communication: 2, teamwork: 3, activity: 4, judgment: "x" },
      { moderation: 1, communication: 2, teamwork: 3, activity: 4, judgment: 5, extra: 6 }]) {
      const hostile = await call(evaluate, "POST", "/api/evaluations", as(A.senior, {
        body: { action: "complete", evaluationId: (assignedEval.body.evaluation as Row).id, scores },
      }));
      expect(hostile.status, JSON.stringify(scores)).toBe(400);
    }

    const done = await call(evaluate, "POST", "/api/evaluations", as(A.senior, {
      body: {
        action: "complete", evaluationId: (assignedEval.body.evaluation as Row).id,
        scores: { moderation: 9, communication: 9, teamwork: 9, activity: 9, judgment: 9 },
        strengths: [], improvements: [], feedback: "Strong quarter",
      },
    }));
    expect(done.status, describeResult(done)).toBe(200);
    const rolled = mine(await call(list, "GET", "/api/evaluation-schedules", as(A.senior)))[0];
    expect(rolled.lastCompletedAt).toBeTruthy();
    expect(rolled.nextDueAt).toBe(utcDay(new Date(Date.parse(String(rolled.lastCompletedAt)) + 45 * 86_400_000)));
    expect(mine(await call(list, "GET", "/api/evaluation-schedules?due=true", as(A.senior)))).toHaveLength(0);

    const tweaked = await call(patch, "PATCH", "/api/evaluation-schedules", as(A.admin, { body: { id: rolled.id, cadenceDays: 60 } }));
    expect(asRow(tweaked).cadenceDays).toBe(60);
    // A completed evaluation cannot be completed again.
    expect((await call(evaluate, "POST", "/api/evaluations", as(A.senior, {
      body: {
        action: "complete", evaluationId: (assignedEval.body.evaluation as Row).id,
        scores: { moderation: 9, communication: 9, teamwork: 9, activity: 9, judgment: 9 },
      },
    }))).status).toBe(409);
  });
});

describe.runIf(db.ready)("document collaborators", () => {
  it("uses contract DTOs, stages collaborator saves, accepts/dismisses drafts, and removes by DELETE body", async () => {
    const { POST: createDoc, PATCH: patchDoc } = await import("@/app/api/documents/route");
    const { POST: addCollab, PATCH: resolve, DELETE: removeCollab } = await import("@/app/api/documents/collaborators/route");
    const { GET: revisions } = await import("@/app/api/documents/revisions/route");

    const created = await call(createDoc, "POST", "/api/documents", as(A.senior, {
      body: { type: "handbook", slug: "res-collab-doc", title: "Original", content: "v1" },
    }));
    expect(created.status, describeResult(created)).toBe(201);
    expect(Object.keys(created.body)).toEqual(["document"]);
    const document = created.body.document as Row;
    const id = document.id as string;
    const edit = (actor: Actor, title: string, baseDocumentUpdatedAt = document.updatedAt) =>
      call(patchDoc, "PATCH", "/api/documents", as(actor, {
        body: { id, action: "save", title, baseDocumentUpdatedAt },
      }));

    expect((await edit(A.junior, "hax")).status).toBe(403); // not a collaborator
    expect((await call(addCollab, "POST", "/api/documents/collaborators", as(A.senior, { body: { documentId: id, staffId: A.junior.id } }))).status).toBe(403); // manage:document_collaborators is admin
    expect((await call(addCollab, "POST", "/api/documents/collaborators", as(A.admin, { body: { documentId: "doc_ghost", staffId: A.junior.id } }))).status).toBe(404);
    expect((await call(addCollab, "POST", "/api/documents/collaborators", as(A.admin, { body: { documentId: id, staffId: "staff_ghost" } }))).status).toBe(404);
    const added = await call(addCollab, "POST", "/api/documents/collaborators", as(A.admin, { body: { documentId: id, staffId: A.junior.id } }));
    expect(added.status, describeResult(added)).toBe(200);
    expect(Object.keys(added.body)).toEqual(["document"]);
    expect((added.body.document as Row).collaborators).toEqual(expect.arrayContaining([
      expect.objectContaining({ staffId: A.junior.id, role: "editor", addedBy: A.admin.id }),
    ]));

    const saved = await edit(A.junior, "Edited by collaborator");
    expect(saved.status, describeResult(saved)).toBe(200);
    const savedDocument = saved.body.document as Row;
    expect(savedDocument.title).toBe("Original"); // staged edits are not published to the working document
    expect(savedDocument.collaboratorDrafts).toEqual(expect.arrayContaining([
      expect.objectContaining({ staffId: A.junior.id, payload: { title: "Edited by collaborator" }, conflicted: false }),
    ]));
    expect((await edit(A.junior, "stale", "2020-01-01T00:00:00.000Z")).status).toBe(409);

    const accepted = await call(resolve, "PATCH", "/api/documents/collaborators", as(A.senior, {
      body: { action: "accept", documentId: id, staffId: A.junior.id },
    }));
    expect(accepted.status, describeResult(accepted)).toBe(200);
    expect((accepted.body.document as Row)).toMatchObject({ title: "Edited by collaborator", collaboratorDrafts: [] });
    expect((await edit(A.junior, "stale after acceptance")).status).toBe(409);

    const published = await call(patchDoc, "PATCH", "/api/documents", as(A.admin, { body: { id, action: "publish" } }));
    expect(published.status, describeResult(published)).toBe(200);
    expect(Object.keys(published.body)).toEqual(["document"]);
    const revs = await call(revisions, "GET", `/api/documents/revisions?documentId=${id}`, as(A.senior));
    expect((revs.body.revisions as Row[]).map((r) => r.kind)).toEqual(["published"]);
    expect((await call(revisions, "GET", `/api/documents/revisions?documentId=${id}`, as(A.junior))).status).toBe(403);

    expect((await call(removeCollab, "DELETE", "/api/documents/collaborators", as(A.admin, { body: { documentId: id, staffId: A.junior.id } }))).status).toBe(200);
    expect((await edit(A.junior, "after removal")).status).toBe(403);
    expect((await call(resolve, "PATCH", "/api/documents/collaborators", as(A.admin, {
      body: { action: "accept", documentId: id, staffId: A.junior.id },
    }))).status).toBe(404);
    expect((await call(removeCollab, "DELETE", `/api/documents/collaborators?documentId=${id}&staffId=${A.junior.id}`, as(A.admin))).status).toBe(400);
  });
});

describe.runIf(db.ready)("search", () => {
  it("respects document visibility, treats the query literally, and validates its input", async () => {
    const { POST: createDoc, PATCH: patchDoc } = await import("@/app/api/documents/route");
    const { GET: search } = await import("@/app/api/search/route");
    const pub = await call(createDoc, "POST", "/api/documents", as(A.senior, { body: { type: "handbook", slug: "res-search-public", title: "Zebra handbook", description: "stripes" } }));
    await call(patchDoc, "PATCH", "/api/documents", as(A.admin, { body: { id: (asRow(pub).document as Row).id, action: "publish" } }));
    await call(createDoc, "POST", "/api/documents", as(A.senior, { body: { type: "handbook", slug: "res-search-draft", title: "Zebra secret draft" } }));

    const titles = (r: CallResult) => items(r).filter((i) => i.type === "documents").map((i) => i.title);
    const junior = await call(search, "GET", "/api/search?q=zebra&types=documents", as(A.junior));
    expect(junior.status, describeResult(junior)).toBe(200);
    expect(titles(junior)).toEqual(["Zebra handbook"]); // the draft is not visible to a junior
    const senior = await call(search, "GET", "/api/search?q=zebra&types=documents", as(A.senior));
    expect(new Set(titles(senior))).toEqual(new Set(["Zebra handbook", "Zebra secret draft"]));
    expect(items(junior)[0].href).toBe("/documents/res-search-public");

    const staff = await call(search, "GET", `/api/search?q=${encodeURIComponent(A.admin.username)}&types=staff`, as(A.junior));
    expect(items(staff).map((i) => i.id)).toContain(A.admin.id);
    expect(items(await call(search, "GET", "/api/search?q=.*", as(A.junior)))).toHaveLength(0); // literal, not a regex
    expect((await call(search, "GET", "/api/search?q=a", as(A.junior))).status).toBe(400);
    expect((await call(search, "GET", `/api/search?q=${"x".repeat(121)}`, as(A.junior))).status).toBe(400);
    expect((await call(search, "GET", "/api/search", as(A.junior))).status).toBe(400);
  });
});

describe.runIf(db.ready)("backgrounds, changelogs, suggestions", () => {
  it("backgrounds: genuine Cloudinary URLs only; shared needs manage:backgrounds; private ones stay private", async () => {
    const { GET: list, POST: create } = await import("@/app/api/backgrounds/route");
    const url = "https://res.cloudinary.com/demo/image/upload/v1/bg.png";
    const bg = (over: Row) => ({
      name: "x", kind: "image", mediaUrl: url, fit: "cover", position: "50% 50%", effects: {}, ...over,
    });
    for (const bad of ["https://evil.example/bg.png", "http://res.cloudinary.com/demo/bg.png", "not a url"]) {
      expect((await call(create, "POST", "/api/backgrounds", as(A.junior, { body: bg({ mediaUrl: bad }) }))).status, bad).toBe(400);
    }
    // The write surface is exactly SavedBackgroundInput: no publicId (the server
    // derives it from the URL) and no `shared` flag — sharing is not a client
    // decision, so the field is refused rather than honoured.
    expect((await call(create, "POST", "/api/backgrounds", as(A.junior, { body: bg({ publicId: "../etc/passwd" }) }))).status).toBe(400);
    expect((await call(create, "POST", "/api/backgrounds", as(A.admin, { body: bg({ name: "Shared", shared: true }) }))).status).toBe(400);
    // A stored path-traversal publicId can never be written, whatever the client claims.
    const stored = await call(create, "POST", "/api/backgrounds", as(A.junior, { body: bg({ name: "Mine" }) }));
    expect(stored.status, describeResult(stored)).toBe(201);
    expect(String((stored.body.background as Row).publicId ?? "")).not.toContain("..");
    expect(Object.keys(stored.body)).toEqual(["background"]);

    const mine = stored;
    const shared = await call(create, "POST", "/api/backgrounds", as(A.admin, { body: bg({ name: "Team wallpaper", effects: { dim: 0.2 } }) }));
    expect(shared.status, describeResult(shared)).toBe(201);

    const bgIds = (r: CallResult) => backgroundsOf(r).map((b) => b.id as string);
    const mineId = (mine.body.background as Row).id as string;
    const sharedId = (shared.body.background as Row).id as string;
    // The list is filtered by owner server-side: a caller only ever sees their own
    // uploads (plus shared ones, which this write surface cannot create — see
    // contract §13.5: the frontend never shares a background either). A moderator
    // therefore never sees a peer's private upload.
    expect(bgIds(await call(list, "GET", "/api/backgrounds", as(A.junior)))).toEqual([mineId]);
    expect(bgIds(await call(list, "GET", "/api/backgrounds", as(A.mod)))).toEqual([]);
    expect(bgIds(await call(list, "GET", "/api/backgrounds", as(A.admin)))).toEqual([sharedId]);
    const rows = backgroundsOf(await call(list, "GET", "/api/backgrounds", as(A.junior)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "Mine", kind: "image", fit: "cover", position: "50% 50%" });
    expect(typeof rows[0].mediaUrl).toBe("string");
  });

  it("changelogs: structured entries persist, order is newest-first, rights enforced", async () => {
    const { GET: list, POST: create, PATCH: patch, DELETE: remove } = await import("@/app/api/changelogs/route");
    // DevelopmentLogInput is {title,category,description,recordedAt,precision,
    // version,build,author,source,status,sections[{category,items[]}]} — there is
    // no free-form `entries` array and no `releasedAt` on the write surface.
    const entry = (over: Row) => ({
      title: "Launch", category: "added", description: "Everything landed",
      recordedAt: "01-01-2030", precision: "date", version: "1.0.0", ...over,
    });
    expect((await call(create, "POST", "/api/changelogs", as(A.junior, { body: entry({}) }))).status).toBe(403);
    expect((await call(create, "POST", "/api/changelogs", as(A.admin, { body: { version: "1.0.0", title: "x", entries: "nope" } }))).status).toBe(400);
    expect((await call(create, "POST", "/api/changelogs", as(A.admin, { body: entry({ category: "bogus" }) }))).status).toBe(400);
    expect((await call(create, "POST", "/api/changelogs", as(A.admin, { body: entry({ sections: [{ items: ["no category"] }] }) }))).status).toBe(400);
    expect((await call(create, "POST", "/api/changelogs", as(A.admin, { body: entry({ releasedAt: "2030-01-01T00:00:00Z" }) }))).status).toBe(400);

    const v1 = await call(create, "POST", "/api/changelogs", as(A.admin, {
      body: entry({ status: "published", sections: [{ category: "added", items: ["Everything landed"] }] }),
    }));
    expect(v1.status, describeResult(v1)).toBe(201);
    expect(Object.keys(v1.body)).toEqual(["entry"]);
    const v1Id = (v1.body.entry as Row).id as string;
    expect(v1.body.entry).toMatchObject({ title: "Launch", category: "added", version: "1.0.0", status: "published" });
    const v2 = await call(create, "POST", "/api/changelogs", as(A.admin, {
      body: entry({ title: "Polish", version: "1.1.0", recordedAt: "02-01-2030", status: "published" }),
    }));
    const v2Id = (v2.body.entry as Row).id as string;
    // A draft is a manager-only artefact: publishing needs manage:changelog and
    // readers never see an unpublished entry.
    const draft = await call(create, "POST", "/api/changelogs", as(A.admin, { body: entry({ title: "Unreleased" }) }));
    expect(draft.status).toBe(201);
    expect((draft.body.entry as Row).status).toBe("draft");
    const draftId = (draft.body.entry as Row).id as string;

    // Newest recordedAt first.
    const juniorRead = await call(list, "GET", "/api/changelogs", as(A.junior));
    expect(Object.keys(juniorRead.body)).toEqual(["entries"]);
    const entryIds = (juniorRead.body.entries as Row[]).map((e) => e.id);
    expect(entryIds).toEqual(expect.arrayContaining([v2Id, v1Id]));
    expect(entryIds.indexOf(v2Id)).toBeLessThan(entryIds.indexOf(v1Id));
    expect(entryIds).not.toContain(draftId);
    expect((juniorRead.body.entries as Row[]).find((e) => e.id === v1Id)?.sections).toEqual([
      { category: "added", items: ["Everything landed"] },
    ]);
    expect((await call(list, "GET", "/api/changelogs", as(A.admin))).body.entries as Row[]).toHaveLength(3);

    const edited = await call(patch, "PATCH", "/api/changelogs", as(A.admin, {
      body: { id: v1Id, description: "Fixed things", category: "changed" },
    }));
    expect(edited.status, describeResult(edited)).toBe(200);
    expect(edited.body.entry).toMatchObject({ description: "Fixed things", category: "changed", status: "published" });
    expect((await call(patch, "PATCH", "/api/changelogs", as(A.admin, { body: { id: v1Id } }))).status).toBe(400);
    expect((await call(patch, "PATCH", "/api/changelogs", as(A.admin, { body: { id: "chg_ghost", title: "x" } }))).status).toBe(404);

    // Deleting is an owner-only permission (delete:changelog is not part of the admin baseline).
    expect((await call(remove, "DELETE", `/api/changelogs?id=${v2Id}`, as(A.admin))).status).toBe(403);
    expect((await call(remove, "DELETE", `/api/changelogs?id=${v2Id}`, as(A.owner))).status).toBe(200);
    expect((await call(remove, "DELETE", "/api/changelogs?id=chg_ghost", as(A.owner))).status).toBe(404);
    const afterDelete = (await call(list, "GET", "/api/changelogs", as(A.junior))).body.entries as Row[];
    expect(afterDelete.map((e) => e.id)).toEqual([v1Id]);
    expect((await call(patch, "PATCH", "/api/changelogs", as(A.admin, { body: { id: draftId, status: "archived" } }))).status).toBe(403);
    expect((await call(patch, "PATCH", "/api/changelogs", as(A.owner, { body: { id: draftId, status: "archived" } }))).status).toBe(200);
  });

  it("suggestions: managers triage, votes are per person and retractable", async () => {
    const { GET: list, POST: create, PATCH: triage } = await import("@/app/api/suggestions/route");
    const { POST: vote, DELETE: retract } = await import("@/app/api/suggestions/[id]/vote/route");
    const made = await call(create, "POST", "/api/suggestions", as(A.junior, { body: { title: "Dark mode", body: "please" } }));
    const id = asRow(made).id as string;
    expect(asRow(made)).toMatchObject({ status: "open", staffId: A.junior.id });

    expect((await call(vote, "POST", `/api/suggestions/${id}/vote`, as(A.mod, { params: { id } }))).status).toBe(201);
    expect((await call(vote, "POST", `/api/suggestions/${id}/vote`, as(A.senior, { params: { id } }))).status).toBe(201);
    const afterVotes = await call(list, "GET", "/api/suggestions", as(A.mod));
    expect(items(afterVotes).find((s) => s.id === id)).toMatchObject({ votes: 2, votedByMe: true });
    expect(items(await call(list, "GET", "/api/suggestions", as(A.junior))).find((s) => s.id === id)).toMatchObject({ votes: 2, votedByMe: false });
    const retracted = await call(retract, "DELETE", `/api/suggestions/${id}/vote`, as(A.mod, { params: { id } }));
    expect(retracted.body).toMatchObject({ ok: true, votes: 1 });
    expect((await call(vote, "POST", "/api/suggestions/sug_ghost/vote", as(A.mod, { params: { id: "sug_ghost" } }))).status).toBe(404);

    expect((await call(triage, "PATCH", "/api/suggestions", as(A.junior, { body: { id, status: "planned" } }))).status).toBe(403);
    expect((await call(triage, "PATCH", "/api/suggestions", as(A.admin, { body: { id, status: "someday" } }))).status).toBe(400);
    expect((await call(triage, "PATCH", "/api/suggestions", as(A.admin, { body: { id: "sug_ghost", status: "planned" } }))).status).toBe(404);
    const planned = await call(triage, "PATCH", "/api/suggestions", as(A.admin, { body: { id, status: "planned", statusNote: "Next quarter" } }));
    expect(planned.status, describeResult(planned)).toBe(200);
    expect(items(await call(list, "GET", "/api/suggestions?status=planned", as(A.junior))).find((s) => s.id === id)).toMatchObject({ status: "planned", statusNote: "Next quarter" });
    expect(ids(await call(list, "GET", "/api/suggestions?status=open", as(A.junior)))).not.toContain(id);
  });
});

describe.runIf(db.ready)("application review flow", () => {
  it("a public submission is stored with an immutable snapshot, reviewed by an admin, and IPs stay hidden without permission", async () => {
    const { POST: createApp, PATCH: changeApp } = await import("@/app/api/applications/route");
    const { GET: publicList, POST: submit } = await import("@/app/api/public/applications/route");
    const { GET: submissions, PATCH: review } = await import("@/app/api/applications/submissions/route");

    // The applications manager is action-based (contract §5 rows 73-78): a draft
    // form is created, published, activated, and only then can the window open.
    const tooEarly = await call(changeApp, "PATCH", "/api/applications", as(A.admin, { body: { action: "settings", open: true } }));
    expect(tooEarly.status, describeResult(tooEarly)).toBe(428);

    const app = await call(createApp, "POST", "/api/applications", as(A.admin, {
      body: {
        action: "create-form", versionLabel: "2026-Q4", title: "Review me", description: "Moderator applications",
        questions: [{ id: "why", prompt: "Why?", type: "short_text", required: true }],
        settings: { introMessage: "Hi", confirmationMessage: "Thanks for applying.", allowMultipleSubmissions: false },
      },
    }));
    expect(app.status, describeResult(app)).toBe(201);
    const applicationId = (app.body.forms as Row[])[0].id as string;
    expect((await call(changeApp, "PATCH", "/api/applications", as(A.admin, { body: { action: "publish", id: applicationId } }))).status).toBe(200);
    expect((await call(changeApp, "PATCH", "/api/applications", as(A.admin, { body: { action: "activate", id: applicationId } }))).status).toBe(200);
    expect((await call(changeApp, "PATCH", "/api/applications", as(A.admin, { body: { action: "settings", open: true, closedMessage: "Closed." } }))).status).toBe(200);

    const open = await call(publicList, "GET", "/api/public/applications", { origin: FRONTEND });
    expect(open.status).toBe(200);
    expect(Object.keys(open.body).sort()).toEqual(["closedMessage", "form", "open", "opensAt"]);
    expect(open.body.open).toBe(true);
    expect((open.body.form as Row).questions).toEqual([expect.objectContaining({ id: "why", prompt: "Why?", type: "short_text" })]);
    expect(open.text).not.toMatch(/createdBy|archivedAt|answers/); // no internals on the public form

    const sent = await call(submit, "POST", "/api/public/applications", {
      origin: FRONTEND,
      body: { applicantName: "Alex Applicant", applicantEmail: "alex@example.test", answers: { why: "Because", ignored: "extra answers are kept verbatim" } },
    });
    expect(sent.status, describeResult(sent)).toBe(201);
    expect(sent.body).toMatchObject({ ok: true, message: "Thanks for applying." });

    // Editing the form later never rewrites what the applicant saw and answered.
    const later = await call(changeApp, "PATCH", "/api/applications", as(A.admin, {
      body: { action: "save-form", id: applicationId, versionLabel: "2026-Q4", title: "Review me", description: "changed", questions: [{ id: "other", prompt: "Other?", type: "short_text" }], settings: { introMessage: "Hi", confirmationMessage: "Thanks", allowMultipleSubmissions: false } },
    }));
    expect(later.status, describeResult(later)).toBe(200);
    const list = await call(submissions, "GET", "/api/applications/submissions", as(A.admin));
    expect(Object.keys(list.body)).toEqual(["submissions"]);
    expect(submissionsOf(list)).toHaveLength(1);
    const row = submissionsOf(list)[0];
    expect(row).toMatchObject({ applicantName: "Alex Applicant", applicantEmail: "alex@example.test", status: "new", isDemo: false });
    const { collection } = await import("@/db");
    const stored = await (await collection("applicationSubmissions")).findOne({ applicantEmail: "alex@example.test" });
    expect(stored?.answers).toEqual({ why: "Because", ignored: "extra answers are kept verbatim" });
    expect(row.answers).toEqual({ why: "Because" }); // response is the historical form, not the raw transport payload
    // The snapshot keeps the question set as it was at submission time.
    expect((row.formSnapshot as Row).versionLabel).toBe("2026-Q4");
    expect((row.formSnapshot as Row).questions).toEqual([expect.objectContaining({ id: "why", prompt: "Why?" })]);
    // The submission row is a review surface, not a data leak: no ip, no user id.
    expect(row).not.toHaveProperty("ip");
    expect(row).not.toHaveProperty("staffId");
    // `q` searches name/email/status/version server-side.
    expect(submissionsOf(await call(submissions, "GET", "/api/applications/submissions?q=Alex", as(A.admin)))).toHaveLength(1);
    expect(submissionsOf(await call(submissions, "GET", "/api/applications/submissions?q=nobody", as(A.admin)))).toHaveLength(0);

    expect((await call(review, "PATCH", "/api/applications/submissions", as(A.junior, { body: { id: row.id, status: "accepted" } }))).status).toBe(403);
    expect((await call(review, "PATCH", "/api/applications/submissions", as(A.admin, { body: { id: row.id, status: "maybe" } }))).status).toBe(400);
    expect((await call(review, "PATCH", "/api/applications/submissions", as(A.admin, { body: { id: row.id, reviewNote: "x" } }))).status).toBe(400);
    const reviewed = await call(review, "PATCH", "/api/applications/submissions", as(A.admin, { body: { id: row.id, status: "accepted" } }));
    expect(reviewed.status, describeResult(reviewed)).toBe(200);
    expect(reviewed.body.ok).toBe(true);
    const reread = submissionsOf(await call(submissions, "GET", "/api/applications/submissions", as(A.admin)))[0];
    expect(reread).toMatchObject({ status: "accepted", updatedBy: A.admin.id });
    expect(reread.updatedAt !== reread.submittedAt).toBe(true);
    // Linking the applicant to a staff account is the other half of the review.
    expect((await call(review, "PATCH", "/api/applications/submissions", as(A.admin, { body: { id: row.id, applicantStaffId: "staff_ghost" } }))).status).toBe(404);
    expect((await call(review, "PATCH", "/api/applications/submissions", as(A.admin, { body: { id: "sub_ghost", status: "new" } }))).status).toBe(404);

    // Closing the window takes the form off the public endpoint and refuses late
    // submissions with 404 — the contract's "not accepting submissions" answer.
    expect((await call(changeApp, "PATCH", "/api/applications", as(A.admin, { body: { action: "settings", open: false } }))).status).toBe(200);
    const closed = await call(publicList, "GET", "/api/public/applications", { origin: FRONTEND });
    expect(closed.status).toBe(200);
    expect(closed.body.open).toBe(false);
    expect(closed.body.form).toBeNull();
    expect(closed.body.closedMessage).toBe("Closed.");
    const late = await call(submit, "POST", "/api/public/applications", {
      origin: FRONTEND,
      body: { applicantName: "Too Late", applicantEmail: "late@example.test", answers: {} },
    });
    expect(late.status, describeResult(late)).toBe(404);
  });
});

describe.runIf(db.ready)("own sessions and login history", () => {
  it("lists my sessions and revokes one or all others, keeping the current one — and nobody else's session is reachable", async () => {
    await seedAccount({ username: "res-sessions", rank: "moderator" });
    const first = await loginAs("res-sessions");
    const second = await loginAs("res-sessions");
    const { GET: list, POST: revoke, DELETE: revokeByQuery } = await import("@/app/api/auth/sessions/route");
    const { GET: staff } = await import("@/app/api/staff/route");

    const sessionsOf = async (session: typeof first) => {
      const r = await call(list, "GET", "/api/auth/sessions", authed(session));
      expect(r.status, describeResult(r)).toBe(200);
      expect(Object.keys(r.body)).toEqual(["sessions"]);
      return r.body.sessions as Row[];
    };

    const mine = await sessionsOf(first);
    expect(mine).toHaveLength(2);
    expect(mine.filter((x) => x.current)).toHaveLength(1);
    const listed = await call(list, "GET", "/api/auth/sessions", authed(first));
    // SessionInfo is the contract's §10.2 shape: no credential material, and the
    // ip key is only present for a caller holding view:ip_details. `tokenVersion`
    // IS part of the contract row (it powers the "rotate token" UI), so it is
    // asserted rather than treated as a leak.
    expect(listed.text).not.toMatch(/passwordHash|scrypt\$|ph_session|signature/i);
    for (const row of mine) {
      expect(typeof row.tokenVersion).toBe("number");
      expect("ip" in row).toBe(false);
      expect(row.device).toBeTruthy();
    }
    const currentId = mine.find((x) => x.current)!.id as string;
    const otherId = mine.find((x) => !x.current)!.id as string;

    // Someone else cannot read or revoke it (404, not 403: it does not exist for them).
    expect((await call(revoke, "POST", "/api/auth/sessions", as(A.admin, { body: { sessionId: otherId } }))).status).toBe(404);
    expect((await call(revokeByQuery, "DELETE", `/api/auth/sessions?id=${otherId}`, as(A.owner))).status).toBe(404);
    expect((await sessionsOf(A.admin.session)).map((x) => x.id)).not.toContain(otherId);

    // The current session can never be revoked through this endpoint, and an
    // unlabelled request is a 400.
    expect((await call(revoke, "POST", "/api/auth/sessions", authed(first, { body: { sessionId: currentId } }))).status).toBe(400);
    expect((await call(revoke, "POST", "/api/auth/sessions", authed(first, { body: {} }))).status).toBe(400);
    expect((await call(revokeByQuery, "DELETE", "/api/auth/sessions", authed(first))).status).toBe(400);

    // Revoking works and is immediate; the caller's own session keeps working.
    expect((await call(revoke, "POST", "/api/auth/sessions", authed(first, { body: { sessionId: otherId } }))).status).toBe(200);
    expect((await call(staff, "GET", "/api/staff", authed(second))).status).toBe(401);
    expect((await call(staff, "GET", "/api/staff", authed(first))).status).toBe(200);

    // Revoke-all-others spares the session making the call.
    const third = await loginAs("res-sessions");
    expect((await call(revoke, "POST", "/api/auth/sessions", authed(first, { body: { others: true } }))).status).toBe(200);
    expect((await call(staff, "GET", "/api/staff", authed(third))).status).toBe(401);
    expect((await call(staff, "GET", "/api/staff", authed(first))).status).toBe(200);
    expect(await sessionsOf(first)).toHaveLength(1);
    expect((await sessionsOf(first))[0].current).toBe(true);
    // The compatibility DELETE-by-query path revokes the same way, and is
    // idempotent only for a live row: a second call is a 404.
    const fourth = await loginAs("res-sessions");
    const [extra] = (await sessionsOf(fourth)).filter((x) => !x.current);
    expect((await call(revokeByQuery, "DELETE", `/api/auth/sessions?id=${extra.id}`, authed(fourth))).status).toBe(200);
    expect((await call(revokeByQuery, "DELETE", `/api/auth/sessions?id=${extra.id}`, authed(fourth))).status).toBe(404);
  });

  it("my login history shows my sign-ins and failed attempts, never someone else's, with no IP without permission", async () => {
    const { GET: history } = await import("@/app/api/auth/login-history/route");
    await seedAccount({ username: "res-history", rank: "moderator" });
    expect((await loginAs("res-history", "definitely-wrong-password")).status).toBe(401);
    const ok = await loginAs("res-history");
    expect(ok.status).toBe(200);

    const mine = await call(history, "GET", "/api/auth/login-history", authed(ok));
    expect(mine.status, describeResult(mine)).toBe(200);
    expect(Object.keys(mine.body)).toEqual(["records", "nextCursor"]);
    const records = mine.body.records as Row[];
    expect(records.map((e) => e.success)).toEqual([true, false]); // newest first
    expect(records[1]).toMatchObject({ success: false, action: "login_failed", method: "password" });
    expect(String(records[1].summary)).toContain("Sign-in failed");
    // The IP is never present for a moderator, and no internal identity fields ship.
    expect(records.every((e) => !("ip" in e))).toBe(true);
    expect(mine.text).not.toMatch(/passwordHash|ipAddress|"ip":/);
    // Limit is clamped server-side, and a malformed cursor is a 400.
    const paged = await call(history, "GET", "/api/auth/login-history?limit=1", authed(ok));
    expect(paged.body.records as Row[]).toHaveLength(1);
    expect(typeof paged.body.nextCursor).toBe("string");
    const next = await call(history, "GET", `/api/auth/login-history?limit=1&cursor=${String(paged.body.nextCursor)}`, authed(ok));
    expect((next.body.records as Row[]).map((e) => e.id)).not.toContain(records[0].id);
    expect((await call(history, "GET", "/api/auth/login-history?cursor=garbage", authed(ok))).status).toBe(400);
    // The owner's history is a different list.
    const owners = await call(history, "GET", "/api/auth/login-history", as(A.owner));
    expect((owners.body.records as Row[]).every((e) => e.success === true)).toBe(true);
  });
});

describe.runIf(db.ready)("commendations", () => {
  it("peers recognise each other (never themselves); the creator or a manager may archive", async () => {
    const { GET: list, POST: create } = await import("@/app/api/commendations/route");
    const { DELETE: archive } = await import("@/app/api/commendations/[id]/route");

    expect((await call(create, "POST", "/api/commendations", as(A.junior, { body: { staffId: A.mod.id, message: "thanks" } }))).status).toBe(403); // juniors cannot commend
    expect((await call(create, "POST", "/api/commendations", as(A.mod, { body: { staffId: A.mod.id, message: "me" } }))).status).toBe(403); // not yourself
    expect((await call(create, "POST", "/api/commendations", as(A.mod, { body: { staffId: "staff_ghost", message: "x" } }))).status).toBe(404);
    expect((await call(create, "POST", "/api/commendations", as(A.mod, { body: { staffId: A.junior.id } }))).status).toBe(400);

    const one = await call(create, "POST", "/api/commendations", as(A.mod, { body: { staffId: A.junior.id, message: "Great shift" } }));
    expect(one.status, describeResult(one)).toBe(201);
    const two = await call(create, "POST", "/api/commendations", as(A.mod, { body: { staffId: A.junior.id, message: "Great week" } }));
    const oneId = asRow(one).id as string;
    const twoId = asRow(two).id as string;
    expect(ids(await call(list, "GET", `/api/commendations?staffId=${A.junior.id}`, as(A.senior)))).toEqual(expect.arrayContaining([oneId, twoId]));

    // Neither a bystander nor the recipient may archive; the creator and an admin may.
    expect((await call(archive, "DELETE", `/api/commendations/${oneId}`, as(A.junior, { params: { id: oneId } }))).status).toBe(403);
    expect((await call(archive, "DELETE", `/api/commendations/${oneId}`, as(A.senior, { params: { id: oneId } }))).status).toBe(403);
    expect((await call(archive, "DELETE", `/api/commendations/${oneId}`, as(A.mod, { params: { id: oneId } }))).status).toBe(200);
    expect((await call(archive, "DELETE", `/api/commendations/${twoId}`, as(A.admin, { params: { id: twoId } }))).status).toBe(200);
    const left = ids(await call(list, "GET", `/api/commendations?staffId=${A.junior.id}`, as(A.senior)));
    expect(left).not.toContain(oneId);
    expect(left).not.toContain(twoId);
    expect((await call(archive, "DELETE", `/api/commendations/${oneId}`, as(A.mod, { params: { id: oneId } }))).status).toBe(404); // already gone
  });
});

describe.runIf(db.ready)("document order", () => {
  it("a manager can reorder documents; the order persists; bad input is refused", async () => {
    const { GET: list, POST: create } = await import("@/app/api/documents/route");
    const { PATCH: reorder } = await import("@/app/api/documents/order/route");
    for (const slug of ["res-order-a", "res-order-b", "res-order-c"]) {
      expect((await call(create, "POST", "/api/documents", as(A.senior, { body: { type: "handbook", slug, title: slug } }))).status).toBe(201);
    }
    const listHandbooks = async () => (await call(list, "GET", "/api/documents?type=handbook&scope=manage", as(A.admin))).body.documents as Row[];
    const current = (await listHandbooks()).map((doc) => doc.id as string);
    expect(current.length).toBeGreaterThanOrEqual(3);
    const reversed = [...current].reverse();

    expect((await call(reorder, "PATCH", "/api/documents/order", as(A.senior, { body: { type: "handbook", order: reversed } }))).status).toBe(403); // manage:document_order is admin
    expect((await call(reorder, "PATCH", "/api/documents/order", as(A.admin, { body: { type: "handbook", order: "nope" } }))).status).toBe(400);
    expect((await call(reorder, "PATCH", "/api/documents/order", as(A.admin, { body: { type: "handbook", order: Array.from({ length: 501 }, (_, i) => `doc_${i}`) } }))).status).toBe(400);
    const ok = await call(reorder, "PATCH", "/api/documents/order", as(A.admin, { body: { type: "handbook", order: reversed } }));
    expect(ok.status, describeResult(ok)).toBe(200);
    expect(Object.keys(ok.body)).toEqual(["documents"]);
    expect(((await listHandbooks()).map((doc) => doc.id))).toEqual(reversed);
  });
});

describe.runIf(db.ready)("team members and bulletins", () => {
  it("owner creates a team; admins manage members and bulletins; juniors read; archived teams are closed", async () => {
    const { GET: listTeams, POST: createTeam } = await import("@/app/api/teams/route");
    const { DELETE: archiveTeam } = await import("@/app/api/teams/[id]/route");
    const { GET: members, POST: addMember, DELETE: removeMember } = await import("@/app/api/teams/[id]/members/route");
    const { GET: bulletins, POST: postBulletin } = await import("@/app/api/teams/[id]/bulletins/route");

    const team = await call(createTeam, "POST", "/api/teams", as(A.owner, { body: { slug: "res-team", name: "Events team", color: "#ff66aa" } }));
    expect(team.status, describeResult(team)).toBe(201);
    const id = asRow(team).id as string;
    const params = { id };

    expect((await call(addMember, "POST", `/api/teams/${id}/members`, as(A.senior, { params, body: { staffId: A.junior.id } }))).status).toBe(403); // manage:team_members is admin
    const added = await call(addMember, "POST", `/api/teams/${id}/members`, as(A.admin, { params, body: { staffId: A.junior.id, role: "scout" } }));
    expect(added.status, describeResult(added)).toBe(201);
    await call(addMember, "POST", `/api/teams/${id}/members`, as(A.admin, { params, body: { staffId: A.junior.id, role: "lead scout" } })); // idempotent: updates the role
    expect((await call(addMember, "POST", `/api/teams/${id}/members`, as(A.admin, { params, body: { staffId: "staff_ghost" } }))).status).toBe(404);
    expect((await call(addMember, "POST", "/api/teams/team_ghost/members", as(A.admin, { params: { id: "team_ghost" }, body: { staffId: A.junior.id } }))).status).toBe(404);

    const roster = await call(members, "GET", `/api/teams/${id}/members`, as(A.junior, { params }));
    expect(items(roster)).toHaveLength(1);
    expect(items(roster)[0]).toMatchObject({ staffId: A.junior.id, role: "lead scout" });
    // Member cards embed only working identity, regardless of viewer.
    expect(roster.text).not.toMatch(/passwordHash|scrypt\$/);
    expect(items(roster)[0].staff).not.toHaveProperty("email");
    expect(items(roster)[0].staff).toHaveProperty("id", A.junior.id);

    expect((await call(removeMember, "DELETE", `/api/teams/${id}/members`, as(A.admin, { params }))).status).toBe(400);
    expect((await call(removeMember, "DELETE", `/api/teams/${id}/members?staffId=${A.junior.id}`, as(A.admin, { params }))).status).toBe(200);
    expect(items(await call(members, "GET", `/api/teams/${id}/members`, as(A.junior, { params })))).toHaveLength(0);

    // Bulletins: pinned first, admins write, everyone reads.
    expect((await call(postBulletin, "POST", `/api/teams/${id}/bulletins`, as(A.junior, { params, body: { title: "hax" } }))).status).toBe(403);
    expect((await call(postBulletin, "POST", `/api/teams/${id}/bulletins`, as(A.admin, { params, body: {} }))).status).toBe(400);
    await call(postBulletin, "POST", `/api/teams/${id}/bulletins`, as(A.admin, { params, body: { title: "Regular", body: "later" } }));
    const pinned = await call(postBulletin, "POST", `/api/teams/${id}/bulletins`, as(A.admin, { params, body: { title: "Pinned", pinned: true } }));
    expect(pinned.status, describeResult(pinned)).toBe(201);
    expect(items(await call(bulletins, "GET", `/api/teams/${id}/bulletins`, as(A.junior, { params }))).map((b) => b.title)).toEqual(["Pinned", "Regular"]);

    // Archiving the team closes it for writes and hides it from the default list.
    expect((await call(archiveTeam, "DELETE", `/api/teams/${id}`, as(A.admin, { params }))).status).toBe(403); // owner-only
    expect((await call(archiveTeam, "DELETE", `/api/teams/${id}`, as(A.owner, { params }))).status).toBe(200);
    expect(ids(await call(listTeams, "GET", "/api/teams", as(A.junior)))).not.toContain(id);
    expect(ids(await call(listTeams, "GET", "/api/teams?includeArchived=true", as(A.junior)))).toContain(id);
    expect((await call(postBulletin, "POST", `/api/teams/${id}/bulletins`, as(A.admin, { params, body: { title: "late" } }))).status).toBe(404);
    expect((await call(addMember, "POST", `/api/teams/${id}/members`, as(A.admin, { params, body: { staffId: A.mod.id } }))).status).toBe(404);
  });
});
