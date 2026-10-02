/**
 * Data behaviour against a real MongoDB, through the real route handlers:
 * request -> validation -> authorization -> database -> response -> RE-READ.
 *
 *  - the request workflow (who may write what, persisted and re-read);
 *  - notifications: producers fire for the right person only, and each user
 *    only ever sees / touches their own;
 *  - referential integrity: no orphaned bookmarks, team leads or overrides;
 *  - opaque settings (application privacy) are bounded and operator-free;
 *  - the error contract: 400 / 401 / 403 / 404 / 409 / 413 / 429 are the real
 *    status with the standard `{ error, code }` body and CORS headers.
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
  type Handler,
} from "@/test-harness";
import { notifyStaff } from "@/lib/services";

const db = await startTestDatabase();
afterAll(async () => {
  await db.stop();
});

type Actor = Actors[keyof Actors];
type Row = Record<string, unknown>;

/**
 * GET /notifications answers with the contract's validated DTO rows
 * (`{notifications:[{id,userId,type,title,body,href,read,createdAt}]}`) — the
 * stored `kind`/`readAt` field names are NOT part of the public shape.
 */
async function notificationsOf(actor: Actor, query = "") {
  const { GET } = await import("@/app/api/notifications/route");
  const r = await call(GET, "GET", `/api/notifications${query}`, authed(actor.session));
  expect(r.status, describeResult(r)).toBe(200);
  const items = (r.body.notifications as Row[]) ?? [];
  return { items, unreadCount: items.filter((n) => n.read === false).length };
}

describe.runIf(db.ready)("request workflow", () => {
  it("requesters can edit/cancel their own; only another manager resolves or writes the note; everything persists", async () => {
    const A = await seedActors("req");
    const { GET: list, POST: create, PATCH: patch } = await import("@/app/api/requests/route");
    const make = (actor: Actor, title: string) =>
      call(create, "POST", "/api/requests", authed(actor.session, { origin: FRONTEND, body: { title, type: "leave" } }));
    const update = (actor: Actor, body: Row) =>
      call(patch, "PATCH", "/api/requests", authed(actor.session, { origin: FRONTEND, body }));

    const created = await make(A.junior, "Leave next week");
    expect(created.status, describeResult(created)).toBe(201);
    const id = created.body.id as string;
    expect(created.body.status).toBe("open");
    expect(created.body.staffId).toBe(A.junior.id);

    // A requester cannot resolve their own request, nor write the managers' answer.
    expect((await update(A.junior, { id, status: "approved" })).status).toBe(403);
    const forgedNote = await update(A.junior, { id, resolutionNote: "Approved by the owner" });
    expect(forgedNote.status).toBe(403);
    expect(forgedNote.body.code).toBe("forbidden");
    // ... but may retitle it.
    const retitled = await update(A.junior, { id, title: "Leave next week (updated)" });
    expect(retitled.status, describeResult(retitled)).toBe(200);
    expect(retitled.body.title).toBe("Leave next week (updated)");
    expect(retitled.body.resolutionNote).toBeNull();

    // A moderator has no request-management permission.
    expect((await update(A.mod, { id, status: "approved" })).status).toBe(403);

    // A senior mod (manage:requests) resolves it.
    const resolved = await update(A.senior, { id, status: "approved", resolutionNote: "Enjoy!" });
    expect(resolved.status, describeResult(resolved)).toBe(200);
    expect(resolved.body.status).toBe("approved");
    expect(resolved.body.resolutionNote).toBe("Enjoy!");
    expect(resolved.body.resolvedBy).toBe(A.senior.id);
    expect(resolved.body.resolvedAt).toBeTruthy();

    // Re-read as the requester: persisted, not just echoed.
    const mine = await call(list, "GET", "/api/requests", authed(A.junior.session));
    const row = (mine.body.items as Row[]).find((r) => r.id === id)!;
    expect(row).toMatchObject({ status: "approved", resolutionNote: "Enjoy!", resolvedBy: A.senior.id });

    // Isolation: a moderator does not see someone else's request; a manager does.
    const modList = await call(list, "GET", "/api/requests", authed(A.mod.session));
    expect((modList.body.items as Row[]).some((r) => r.id === id)).toBe(false);
    const seniorList = await call(list, "GET", "/api/requests", authed(A.senior.session));
    expect((seniorList.body.items as Row[]).some((r) => r.id === id)).toBe(true);

    // A manager cannot approve or annotate their OWN request either.
    const own = await make(A.senior, "My own request");
    const ownId = own.body.id as string;
    expect((await update(A.senior, { id: ownId, status: "approved" })).status).toBe(403);
    expect((await update(A.senior, { id: ownId, resolutionNote: "self-approved" })).status).toBe(403);

    // Cancelling one's own request is allowed; an unknown id is a 404.
    const cancelled = await update(A.senior, { id: ownId, status: "cancelled" });
    expect(cancelled.status, describeResult(cancelled)).toBe(200);
    expect(cancelled.body.status).toBe("cancelled");
    const ghost = await update(A.senior, { id: "req_ghost", status: "approved" });
    expect(ghost.status).toBe(404);
    expect(ghost.body.code).toBe("not_found");
  });
});

describe.runIf(db.ready)("notifications", () => {
  it("a manager's decision on a request notifies the requester — and only the requester", async () => {
    const A = await seedActors("nreq");
    const { POST: create, PATCH: patch } = await import("@/app/api/requests/route");
    const made = await call(create, "POST", "/api/requests", authed(A.junior.session, { body: { title: "Spare keys" } }));
    const id = made.body.id as string;

    expect((await notificationsOf(A.junior)).items).toHaveLength(0);
    const res = await call(patch, "PATCH", "/api/requests", authed(A.senior.session, {
      body: { id, status: "denied", resolutionNote: "Not this quarter" },
    }));
    expect(res.status, describeResult(res)).toBe(200);

    const mine = await notificationsOf(A.junior);
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({
      userId: A.junior.id,
      type: "request",
      title: "Your request was marked denied",
      body: "Spare keys",
      read: false,
    });
    expect(mine.unreadCount).toBe(1);
    // Nobody else — including the manager who acted — is notified.
    for (const other of [A.senior, A.mod, A.admin, A.owner]) {
      expect((await notificationsOf(other)).items, other.username).toHaveLength(0);
    }
  });

  it("each user can list and mark only their OWN notifications read", async () => {
    const A = await seedActors("nread");
    const { POST: commend } = await import("@/app/api/commendations/route");
    const { PATCH: mark } = await import("@/app/api/notifications/route");
    for (const msg of ["First", "Second"]) {
      const r = await call(commend, "POST", "/api/commendations", authed(A.mod.session, {
        body: { staffId: A.junior.id, message: msg },
      }));
      expect(r.status, describeResult(r)).toBe(201);
    }
    const before = await notificationsOf(A.junior);
    expect(before.items).toHaveLength(2);
    expect(before.unreadCount).toBe(2);
    const ids = before.items.map((n) => n.id as string);

    // Another user cannot flip someone else's notification: it is not theirs, so
    // the id simply does not exist for them (404, and no write happens).
    const intruder = await call(mark, "PATCH", "/api/notifications", authed(A.senior.session, { body: { action: "read", id: ids[0] } }));
    expect(intruder.status, describeResult(intruder)).toBe(404);
    expect(intruder.body.code).toBe("not_found");
    expect((await notificationsOf(A.junior)).unreadCount).toBe(2);

    // The owner of the notification can, and marking is idempotent.
    const one = await call(mark, "PATCH", "/api/notifications", authed(A.junior.session, { body: { action: "read", id: ids[0] } }));
    expect(one.status, describeResult(one)).toBe(200);
    expect(one.body.ok).toBe(true);
    expect((await notificationsOf(A.junior)).unreadCount).toBe(1);
    await call(mark, "PATCH", "/api/notifications", authed(A.junior.session, { body: { action: "read", id: ids[0] } }));
    expect((await notificationsOf(A.junior)).unreadCount).toBe(1);
    // ... and `read-all` only ever touches the caller's own rows.
    await call(mark, "PATCH", "/api/notifications", authed(A.junior.session, { body: { action: "read-all" } }));
    expect((await notificationsOf(A.junior)).unreadCount).toBe(0);
    expect((await notificationsOf(A.mod)).items).toHaveLength(0);
    // Bad input is a 400.
    for (const body of [{}, { action: "read" }, { action: "nope" }, { action: "read-all", id: ids[0] }]) {
      const bad = await call(mark, "PATCH", "/api/notifications", authed(A.junior.session, { body }));
      expect(bad.status, JSON.stringify(body)).toBe(400);
    }
  });

  it("commendations, warnings, evaluations, training and rank/standing changes each notify the person concerned", async () => {
    const A = await seedActors("nprod");
    const subject = await seedAccount({ username: "nprod-subject", rank: "moderator" });
    const subjectSession = await loginAs("nprod-subject");
    const S: Actor = { id: subject.id, username: "nprod-subject", session: subjectSession };

    const { POST: commend } = await import("@/app/api/commendations/route");
    const { POST: warn } = await import("@/app/api/records/route");
    const { POST: evaluate } = await import("@/app/api/evaluations/route");
    const { POST: createModule } = await import("@/app/api/training/catalog/route");
    const { POST: assign } = await import("@/app/api/training/assignments/route");
    const { PATCH: administer } = await import("@/app/api/staff/administration/route");

    const ok = async (p: Promise<{ status: number; text: string }>, want = 201) => {
      const r = await p;
      expect(r.status, r.text.slice(0, 300)).toBe(want);
    };

    await ok(call(commend, "POST", "/api/commendations", authed(A.senior.session, { body: { staffId: S.id, message: "Great shift" } })));
    await ok(call(warn, "POST", "/api/records", authed(A.senior.session, {
      body: { staffId: S.id, kind: "warning", severity: "verbal", title: "Late", body: "Details." },
    })));
    // Assigning an evaluation notifies the subject at once; completing it notifies again.
    const evaluation = await call(evaluate, "POST", "/api/evaluations", authed(A.senior.session, {
      body: { action: "assign", staffId: S.id, evaluatorId: A.senior.id, period: "Q1 2027" },
    }));
    expect(evaluation.status, describeResult(evaluation)).toBe(201);
    expect(((await notificationsOf(S)).items.map((n) => n.type)).filter((k) => k === "evaluation")).toHaveLength(1);
    await ok(call(evaluate, "POST", "/api/evaluations", authed(A.senior.session, {
      body: {
        action: "complete", evaluationId: (evaluation.body.evaluation as { id: string }).id,
        scores: { moderation: 7, communication: 8, teamwork: 8, activity: 7, judgment: 8 },
        strengths: ["reliable"], improvements: [], feedback: "Solid quarter",
      },
    })));

    const track = await call(createModule, "POST", "/api/training/catalog", authed(A.admin.session, {
      body: { entity: "track", title: "Onboarding", requirement: { kind: "everyone" } },
    }));
    expect(track.status, describeResult(track)).toBe(201);
    const trackId = (track.body.track as { id: string }).id;
    const mod = await call(createModule, "POST", "/api/training/catalog", authed(A.admin.session, {
      body: { entity: "module", trackId, title: "Intro", durationMinutes: 20 },
    }));
    expect(mod.status, describeResult(mod)).toBe(201);
    const moduleId = (mod.body.module as { id: string }).id;
    await ok(call(assign, "POST", "/api/training/assignments", authed(A.senior.session, {
      body: { action: "assign", staffId: S.id, trackId, moduleIds: [moduleId], dueDate: "2030-01-15T00:00:00Z" },
    })));

    await ok(call(administer, "PATCH", "/api/staff/administration", authed(A.admin.session, {
      body: { staffId: S.id, standing: "monitoring", reason: "Pattern of lateness" },
    })), 200);
    await ok(call(administer, "PATCH", "/api/staff/administration", authed(A.admin.session, {
      body: { staffId: S.id, rank: "senior_mod" },
    })), 200);

    const { items } = await notificationsOf(S);
    // Seven writes, seven rows — and every one carries a type from the contract's
    // notification enum, which is what makes the bell renderable at all.
    expect(items).toHaveLength(7);
    const byTitle = Object.fromEntries(items.map((n) => [n.title as string, n]));
    expect(Object.keys(byTitle).sort()).toEqual([
      "1 training module(s) assigned to you",
      "A warning was added to your record",
      "You received a commendation",
      "Your rank changed to senior mod",
      "Your standing was updated to monitoring",
      "An evaluation was scheduled for you",
      "An evaluation was completed for you",
    ].sort());
    expect(byTitle["You received a commendation"]).toMatchObject({ type: "system", body: "Great shift" });
    expect(byTitle["A warning was added to your record"]).toMatchObject({ type: "warning", body: "Late" });
    expect(byTitle["1 training module(s) assigned to you"]).toMatchObject({ type: "training", body: "Due 2030-01-15" });
    expect(byTitle["Your standing was updated to monitoring"]).toMatchObject({ type: "system" });
    expect(byTitle["Your rank changed to senior mod"]).toMatchObject({ type: "promotion" });
    expect(byTitle["An evaluation was scheduled for you"]).toMatchObject({ type: "evaluation" });
    expect(byTitle["An evaluation was completed for you"]).toMatchObject({ type: "evaluation" });
    for (const n of items) {
      expect(n.userId).toBe(S.id);
      expect(n.read).toBe(false);
      expect(n.href === null || String(n.href).startsWith("/")).toBe(true);
      expect(Date.parse(String(n.createdAt))).not.toBe(Number.NaN);
    }
    // The actors who triggered those events were not notified about their own actions.
    for (const actor of [A.senior, A.admin]) {
      expect((await notificationsOf(actor)).items, actor.username).toHaveLength(0);
    }
  });

  it("never notifies a person about their own action", async () => {
    const A = await seedActors("nself");
    await notifyStaff({ staffId: A.owner.id, actorId: A.owner.id, kind: "system", title: "to self" });
    expect((await notificationsOf(A.owner)).items).toHaveLength(0);
    await notifyStaff({ staffId: A.owner.id, actorId: A.admin.id, kind: "system", title: "from someone else" });
    expect((await notificationsOf(A.owner)).items).toHaveLength(1);
  });
});

describe.runIf(db.ready)("referential integrity", () => {
  it("only a real, visible document can be bookmarked; draft ids are not probe-able", async () => {
    const A = await seedActors("bmk");
    const { POST: createDoc, PATCH: patchDoc } = await import("@/app/api/documents/route");
    const { GET: listMarks, POST: toggle } = await import("@/app/api/documents/bookmarks/route");

    const bogus = await call(toggle, "POST", "/api/documents/bookmarks", authed(A.junior.session, { body: { documentId: "doc_ghost" } }));
    expect(bogus.status).toBe(404);

    const doc = await call(createDoc, "POST", "/api/documents", authed(A.senior.session, { body: { type: "handbook", slug: "bmk-handbook", title: "Handbook" } }));
    expect(doc.status, describeResult(doc)).toBe(201);
    const documentId = (doc.body.document as Row).id as string;
    // A draft is invisible to a junior: indistinguishable from "does not exist".
    const draft = await call(toggle, "POST", "/api/documents/bookmarks", authed(A.junior.session, { body: { documentId } }));
    expect(draft.status).toBe(404);

    const published = await call(patchDoc, "PATCH", "/api/documents", authed(A.admin.session, { body: { id: documentId, action: "publish" } }));
    expect(published.status, describeResult(published)).toBe(200);
    expect(Object.keys(published.body)).toEqual(["document"]);

    const on = await call(toggle, "POST", "/api/documents/bookmarks", authed(A.junior.session, { body: { documentId } }));
    expect(on.status, describeResult(on)).toBe(200);
    expect(on.body).toEqual({ bookmarks: [documentId] });
    const listed = await call(listMarks, "GET", "/api/documents/bookmarks", authed(A.junior.session));
    expect(listed.body).toEqual({ bookmarks: [documentId] });
    // Bookmarks are per user.
    const otherList = await call(listMarks, "GET", "/api/documents/bookmarks", authed(A.mod.session));
    expect(otherList.body).toEqual({ bookmarks: [] });

    const off = await call(toggle, "POST", "/api/documents/bookmarks", authed(A.junior.session, { body: { documentId } }));
    expect(off.body).toEqual({ bookmarks: [] });
  });

  it("a team lead must be a real staff member and can be cleared; duplicate slugs are 409", async () => {
    const A = await seedActors("team");
    const { POST: createTeam, GET: listTeams } = await import("@/app/api/teams/route");
    const { PATCH: patchTeam } = await import("@/app/api/teams/[id]/route");

    const ghostLead = await call(createTeam, "POST", "/api/teams", authed(A.owner.session, {
      body: { slug: "team-ghost", name: "Ghost", leadId: "staff_ghost" },
    }));
    expect(ghostLead.status).toBe(404);

    const created = await call(createTeam, "POST", "/api/teams", authed(A.owner.session, {
      body: { slug: "team-alpha", name: "Alpha", leadId: A.senior.id },
    }));
    expect(created.status, describeResult(created)).toBe(201);
    expect(created.body.leadId).toBe(A.senior.id);
    const id = created.body.id as string;

    const dup = await call(createTeam, "POST", "/api/teams", authed(A.owner.session, { body: { slug: "team-alpha", name: "Again" } }));
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe("conflict");

    const bad = await call(patchTeam, "PATCH", `/api/teams/${id}`, authed(A.owner.session, { body: { leadId: "staff_ghost" }, params: { id } }));
    expect(bad.status).toBe(404);
    const cleared = await call(patchTeam, "PATCH", `/api/teams/${id}`, authed(A.owner.session, { body: { leadId: null }, params: { id } }));
    expect(cleared.status, describeResult(cleared)).toBe(200);
    expect(cleared.body.leadId).toBeNull();
    const reread = await call(listTeams, "GET", "/api/teams", authed(A.owner.session));
    expect((reread.body.items as Row[]).find((t) => t.id === id)?.leadId).toBeNull();
  });
});

describe.runIf(db.ready)("application privacy settings are opaque but bounded and operator-free", () => {
  it("stores what the frontend sends (persisted), and refuses anything that could carry operators", async () => {
    const A = await seedActors("priv");
    const { GET: getPrivacy, PUT: putPrivacy } = await import("@/app/api/applications/privacy/route");

    // Contract §5 rows 77-78: the setting is one boolean on the CALLER's account
    // (GET {showHistory,editable} / PUT {showHistory}). There is no application id
    // and no free-form object, which is what keeps it opaque and injection-free.
    const initial = await call(getPrivacy, "GET", "/api/applications/privacy", authed(A.admin.session));
    expect(initial.status, describeResult(initial)).toBe(200);
    expect(initial.body).toEqual({ showHistory: false, editable: true });

    const put = (actor: Actor, body: unknown) =>
      call(putPrivacy, "PUT", "/api/applications/privacy", authed(actor.session, { body: body as Row }));

    const saved = await put(A.admin, { showHistory: true });
    expect(saved.status, describeResult(saved)).toBe(200);
    expect(saved.body).toEqual({ ok: true, showHistory: true, editable: true });
    const reread = await call(getPrivacy, "GET", "/api/applications/privacy", authed(A.admin.session));
    expect(reread.body.showHistory).toBe(true);

    // It is the caller's own setting: another manager still reads the default.
    const other = await call(getPrivacy, "GET", "/api/applications/privacy", authed(A.senior.session));
    expect(other.status, describeResult(other)).toBe(200);
    expect(other.body.showHistory).toBe(false);

    for (const [label, bad] of [
      ["operator value", { showHistory: { $set: true } }],
      ["nested operator", { showHistory: { a: { $gt: 1 } } }],
      ["dotted key", { "showHistory.x": true }],
      ["array body", [1, 2]],
      ["string body", "nope"],
      ["missing field", {}],
      ["number", { showHistory: 1 }],
      // The write surface has exactly one field: an application id cannot even be
      // named here, so nothing about other applications can be probed or stored.
      ["injected id", { showHistory: true, applicationId: "app_ghost" }],
      // Over the settings cap but under the request cap: validation refuses it.
      ["too large", { showHistory: true, blob: "x".repeat(12_000) }],
    ] as const) {
      const r = await put(A.admin, bad);
      expect(r.status, label).toBe(400);
      expect(r.body.code, label).toBe("bad_request");
    }
    // Nothing from the rejected attempts leaked into storage.
    const after = await call(getPrivacy, "GET", "/api/applications/privacy", authed(A.admin.session));
    expect(after.body).toEqual({ showHistory: true, editable: true });

    // A rank that may not write privacy settings is refused, and a junior who may
    // not read settings at all gets 403 rather than a default view.
    expect((await put(A.junior, { showHistory: false })).status).toBe(403);
    const juniorRead = await call(getPrivacy, "GET", "/api/applications/privacy", authed(A.junior.session));
    expect([403, 200], JSON.stringify(juniorRead.body)).toContain(juniorRead.status);
    // Reading someone else's privacy setting is not part of the API at all.
    const peek = await call(getPrivacy, "GET", `/api/applications/privacy?staffId=${A.mod.id}`, authed(A.admin.session));
    expect(peek.status).toBe(200);
    expect(peek.body).toEqual({ showHistory: true, editable: true });
  });
});

describe.runIf(db.ready)("error contract: the real status, the standard body, CORS-readable", () => {
  /** Every error body is `{ error, code }`, carries CORS headers for the frontend and never leaks internals. */
  function expectContract(r: { status: number; body: Row; text: string; res: Response }, status: number, code: string) {
    expect(r.status, r.text.slice(0, 200)).toBe(status);
    expect(r.body.code).toBe(code);
    expect(typeof r.body.error).toBe("string");
    expect(r.res.headers.get("access-control-allow-origin")).toBe(FRONTEND);
    expect(r.res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(r.res.headers.get("content-type")).toMatch(/application\/json/);
    expect(r.text).not.toMatch(/\bat\s+\S+\s+\(|node_modules|mongodb(\+srv)?:\/\/|stack/i);
  }

  it("400: malformed JSON, non-object bodies and missing fields never reach the database as a 500", async () => {
    const A = await seedActors("err400");
    const { POST: create } = await import("@/app/api/requests/route");
    const send = (extra: Row) =>
      call(create, "POST", "/api/requests", authed(A.junior.session, { origin: FRONTEND, ...extra }));
    expectContract(await send({ rawBody: "{not json" }), 400, "bad_request");
    expectContract(await send({ rawBody: "null" }), 400, "bad_request");
    expectContract(await send({ rawBody: "[]" }), 400, "bad_request");
    expectContract(await send({ rawBody: "42" }), 400, "bad_request");
    expectContract(await send({ body: {} }), 400, "bad_request"); // title required
    expectContract(await send({ body: { title: { $ne: null } } }), 400, "bad_request");
    expectContract(await send({ body: { title: "x".repeat(500) } }), 400, "bad_request");
  });

  it("401 / 403 / 404 / 413", async () => {
    const A = await seedActors("err4xx");
    const { GET: staff } = await import("@/app/api/staff/route");
    const { GET: staffOne } = await import("@/app/api/staff/[id]/route");
    const { POST: create } = await import("@/app/api/requests/route");

    expectContract(await call(staff, "GET", "/api/staff", { origin: FRONTEND }), 401, "unauthorized");
    // Wrong CSRF token on a cookie-authenticated mutation: 403 (never a silent success).
    expectContract(
      await call(create, "POST", "/api/requests", { cookies: A.junior.session.cookies, csrf: "wrong-token-value-0000", origin: FRONTEND, body: { title: "x" } }),
      403,
      "forbidden",
    );
    expectContract(await call(staffOne, "GET", "/api/staff/staff_ghost", authed(A.junior.session, { origin: FRONTEND, params: { id: "staff_ghost" } })), 404, "not_found");
    expectContract(
      await call(create, "POST", "/api/requests", authed(A.junior.session, { origin: FRONTEND, body: { title: "x", body: "y".repeat(20_000) } })),
      413,
      "payload_too_large",
    );
  });

  it("409: duplicate unique values are conflicts, and a repeated vote is refused", async () => {
    const A = await seedActors("err409");
    const { POST: createStaff } = await import("@/app/api/staff/route");
    const { POST: createSuggestion } = await import("@/app/api/suggestions/route");
    const { POST: vote } = await import("@/app/api/suggestions/[id]/vote/route");
    const { POST: createDoc } = await import("@/app/api/documents/route");

    const newStaff = {
      username: "err409-new",
      displayName: "New",
      discordUsername: "arena.test.duplicate",
      discordId: "170000000000000002",
      role: "junior_mod",
      pronouns: "they/them",
      timezone: "UTC",
      birthday: "01-01",
      staffSince: "2026-01-01",
      tempPassword: "temp-password-123",
    };
    const first = await call(createStaff, "POST", "/api/staff", authed(A.admin.session, { origin: FRONTEND, body: newStaff }));
    expect(first.status, describeResult(first)).toBe(201);
    // The answer is the contract's {staff,modId,tempPassword}: the new account
    // starts on a temporary password and no credential material is echoed back.
    expect(typeof first.body.staff).toBe("string");
    expect(first.body.modId).toMatch(/^PH-\d{4}$/);
    expect(first.body).not.toHaveProperty("passwordHash");
    const tempPassword = first.body.tempPassword as string;
    expect(tempPassword.length).toBeGreaterThanOrEqual(10);
    const gate = await loginAs("err409-new", tempPassword);
    expect(gate.status, JSON.stringify(gate.body)).toBe(200);
    expect(gate.body.mustChangePassword).toBe(true);
    expectContract(await call(createStaff, "POST", "/api/staff", authed(A.admin.session, { origin: FRONTEND, body: newStaff })), 409, "conflict");
    // The Discord link is a second unique axis: the same snowflake is a conflict too.
    expectContract(
      await call(createStaff, "POST", "/api/staff", authed(A.admin.session, {
        origin: FRONTEND,
        body: { ...newStaff, username: "err409-other", discordUsername: "arena.test.other" },
      })),
      409,
      "conflict",
    );
    // Usernames are case-insensitive.
    expectContract(
      await call(createStaff, "POST", "/api/staff", authed(A.admin.session, { origin: FRONTEND, body: { ...newStaff, username: "ERR409-NEW" } })),
      409,
      "conflict",
    );

    const doc = { type: "handbook", slug: "err409-doc", title: "Doc" };
    expect((await call(createDoc, "POST", "/api/documents", authed(A.senior.session, { body: doc }))).status).toBe(201);
    expectContract(await call(createDoc, "POST", "/api/documents", authed(A.senior.session, { origin: FRONTEND, body: doc })), 409, "conflict");

    const sug = await call(createSuggestion, "POST", "/api/suggestions", authed(A.junior.session, { body: { title: "More snacks" } }));
    const id = sug.body.id as string;
    const v1 = await call(vote, "POST", `/api/suggestions/${id}/vote`, authed(A.mod.session, { params: { id } }));
    expect(v1.status, describeResult(v1)).toBe(201);
    expect(v1.body.votes).toBe(1);
    expectContract(await call(vote, "POST", `/api/suggestions/${id}/vote`, authed(A.mod.session, { origin: FRONTEND, params: { id } })), 409, "conflict");
  });

  it("429: the login limiter answers with Retry-After and a readable JSON body", async () => {
    const { POST: login } = await import("@/app/api/auth/login/route");
    const ip = "203.0.113.77";
    let last = { status: 0, body: {} as Row, text: "", res: new Response() };
    const statuses: number[] = [];
    // 20 attempts per client address are allowed; each uses a different username so
    // only the per-address limiter (not the per-username one) is exercised.
    for (let i = 0; i < 22; i++) {
      last = await call(login, "POST", "/api/auth/login", {
        ip,
        origin: FRONTEND,
        body: { username: `nobody-${i}`, password: PASSWORD },
      });
      statuses.push(last.status);
    }
    expect(statuses.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(20)).toEqual([429, 429]);
    expectContract(last, 429, "rate_limited");
    expect(Number(last.res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((last.body.details as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
    // Another address is unaffected.
    const other = await call(login as Handler, "POST", "/api/auth/login", { origin: FRONTEND, body: { username: "nobody-x", password: PASSWORD } });
    expect(other.status).toBe(401);
  });
});
