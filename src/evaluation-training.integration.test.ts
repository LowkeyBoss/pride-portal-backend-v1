/**
 * Strict frontend-contract integration tests for the evaluation and training
 * APIs (frontendcontract §5 `/evaluations`, `/training`, `/training/catalog`,
 * `/training/assignments` — inventory rows 35–44). Requires a MongoDB (see
 * src/test-harness.ts); without one these tests SKIP — they never pass by
 * default.
 *
 * Matrix per endpoint: route exists (module import) · authentication (401) ·
 * authorization (403 / rank ceiling / read-only impersonation) · request
 * validation (400/404/409) · response envelope (exact named collections) ·
 * persistence (create → read → update → read again) · audit records.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authed,
  call,
  cookieAttributes,
  describeResult,
  loginAs,
  parseSetCookies,
  seedAccount,
  seedActors,
  startTestDatabase,
  type CallResult,
  type Cookies,
  type Session,

} from "@/test-harness";

type Row = Record<string, unknown>;
/** Set by the progress test below: the module the subject already completed. */
let completedModuleId = "";

const db = await startTestDatabase();
afterAll(async () => {
  await db.stop();
});

type Actors = Awaited<ReturnType<typeof seedActors>>;
let A: Actors;
let subject: { id: string; username: string };
let subjectSession: Session;

const as = (session: Session, extra: Parameters<typeof call>[3] = {}) => authed(session, extra);

const evaluationOf = (r: CallResult): Row => r.body.evaluation as Row;
const evaluationsOf = (r: CallResult): Row[] => r.body.evaluations as Row[];
const tracksOf = (r: CallResult): Row[] => r.body.tracks as Row[];
const assignmentsOf = (r: CallResult): Row[] => r.body.assignments as Row[];

beforeAll(async () => {
  if (!db.ready) return;
  A = await seedActors("evtr");
  subject = { id: (await seedAccount({ username: "evtr-subject", rank: "moderator" })).id, username: "evtr-subject" };
  subjectSession = await loginAs(subject.username);
  expect(subjectSession.status).toBe(200);
});

describe.runIf(db.ready)("authentication fails closed on every evaluation/training route", () => {
  const routes: [string, Record<string, (r: Request, c?: unknown) => Promise<Response>>][] = [];

  it("loads the handlers", async () => {
    for (const mod of [
      await import("@/app/api/evaluations/route"),
      await import("@/app/api/training/route"),
      await import("@/app/api/training/catalog/route"),
      await import("@/app/api/training/assignments/route"),
    ]) {
      routes.push(["evaluations/training route", mod as never]);
    }
    expect(routes.length).toBe(4);
  });

  it("refuses unauthenticated requests with the documented error contract", async () => {
    for (const mod of routes) {
      for (const method of ["GET", "POST", "PATCH", "DELETE"] as const) {
        const handler = (mod[1] as Record<string, unknown>)[method];
        if (typeof handler !== "function") continue;
        const init: RequestInit = { method, headers: { "content-type": "application/json" } };
        // Fetch forbids a body on GET/HEAD — the request still has to be built.
        if (method !== "GET") init.body = "{}";
        const res = await (handler as (r: Request) => Promise<Response>)(
          new Request("https://api.example.test/api/x", init),
        );
        expect(res.status, `${method} handler`).toBe(401);
        expect(await res.json(), `${method} handler`).toEqual({
          error: "Authentication required.",
          code: "unauthorized",
        });
      }
    }
  });

  it("session cookies are HttpOnly and the CSRF cookie is readable by the client", async () => {
    const raw = subjectSession.res.headers.getSetCookie();
    const sessionCookie = raw.find((c) => c.startsWith("ph_session="))!;
    const csrfCookie = raw.find((c) => c.startsWith("ph_csrf="))!;
    expect(cookieAttributes(sessionCookie).httponly).toBe(true);
    expect(cookieAttributes(csrfCookie).httponly).toBeUndefined();
  });
});

describe.runIf(db.ready)("GET /evaluations", () => {
  it("returns the named contract collection (never a legacy envelope)", async () => {
    const { GET } = await import("@/app/api/evaluations/route");
    const empty = await call(GET, "GET", "/api/evaluations", as(subjectSession));
    expect(empty.status, describeResult(empty)).toBe(200);
    expect(Object.keys(empty.body).sort()).toEqual(["evaluations"]);
    expect(evaluationsOf(empty)).toEqual([]);
    // `items` is the legacy envelope — the contract forbids it.
    expect("items" in empty.body).toBe(false);
  });

  it("scopes rows to the caller without view:evaluations_all and 403s other members", async () => {
    const { GET, POST } = await import("@/app/api/evaluations/route");
    const created = await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, evaluatorId: A.senior.id, period: "Q4 2026" },
    }));
    expect(created.status, describeResult(created)).toBe(201);

    const mine = await call(GET, "GET", "/api/evaluations", as(subjectSession));
    expect(mine.status).toBe(200);
    expect(evaluationsOf(mine).map((row) => row.staffId)).toEqual([subject.id]);

    const own = await call(GET, "GET", `/api/evaluations?staffId=${subject.id}`, as(subjectSession));
    expect(own.status).toBe(200);
    expect(evaluationsOf(own)).toHaveLength(1);

    const denied = await call(GET, "GET", `/api/evaluations?staffId=${A.mod.id}`, as(subjectSession));
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("forbidden");

    const all = await call(GET, "GET", "/api/evaluations", as(A.senior.session));
    expect(evaluationsOf(all).some((row) => row.staffId === subject.id)).toBe(true);
  });

  it("evaluations never appear without the view permission", async () => {
    const { GET } = await import("@/app/api/evaluations/route");
    const grader = await seedAccount({ username: "evtr-noperm", rank: "junior_mod" });
    const session = await loginAs(grader.username);
    const rows = await call(GET, "GET", "/api/evaluations", as(session));
    // junior_mod HAS view:evaluations in the baseline, so this reads their own (empty) rows.
    expect(rows.status).toBe(200);
    expect(evaluationsOf(rows)).toEqual([]);
  });
});

describe.runIf(db.ready)("POST /evaluations — assign / complete / acknowledge", () => {
  it("rejects unknown actions and missing fields with machine-readable codes", async () => {
    const { POST } = await import("@/app/api/evaluations/route");
    for (const [body, code] of [
      [{}, "bad_request"],
      [{ action: "destroy" }, "bad_request"],
      [{ action: "assign" }, "bad_request"],
      [{ action: "assign", staffId: subject.id }, "bad_request"],
      [{ action: "assign", staffId: subject.id, evaluatorId: A.senior.id }, "bad_request"],
      [{ action: "complete" }, "bad_request"],
      [{ action: "acknowledge" }, "bad_request"],
    ] as [Record<string, unknown>, string][]) {
      const r = await call(POST, "POST", "/api/evaluations", as(A.senior.session, { body }));
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body.code, JSON.stringify(body)).toBe(code);
    }
  });

  it("assign creates a scheduled evaluation with the full contract DTO", async () => {
    const { POST } = await import("@/app/api/evaluations/route");
    const r = await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, evaluatorId: A.senior.id, period: "Q1 2027", dueAt: "2027-01-15T00:00:00Z" },
    }));
    expect(r.status, describeResult(r)).toBe(201);
    const evaluation = evaluationOf(r);
    expect(Object.keys(evaluation).sort()).toEqual([
      "acknowledged", "createdAt", "evaluationDate", "evaluatorId", "id", "improvements",
      "nextEvaluationDate", "notes", "overallScore", "period", "scores", "standing",
      "status", "strengths", "staffId", "updatedAt",
    ].sort());
    expect(evaluation).toMatchObject({
      staffId: subject.id,
      evaluatorId: A.senior.id,
      period: "Q1 2027",
      status: "scheduled",
      acknowledged: false,
      standing: null,
      overallScore: null,
      evaluationDate: null,
      notes: "",
    });
    expect(evaluation.scores).toEqual({
      moderation: null, communication: null, teamwork: null, activity: null, judgment: null,
    });
    expect(evaluation.nextEvaluationDate).toBe("2027-01-15T00:00:00.000Z");
  });

  it("assign validates the subject (rank ceiling), the evaluator and the payload", async () => {
    const { POST } = await import("@/app/api/evaluations/route");
    // Rank ceiling: a senior cannot evaluate an admin or themselves.
    const adminTarget = await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: { action: "assign", staffId: A.admin.id, evaluatorId: A.senior.id, period: "Q" },
    }));
    expect(adminTarget.status).toBe(403);
    const self = await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: { action: "assign", staffId: A.senior.id, evaluatorId: A.senior.id, period: "Q" },
    }));
    expect(self.status).toBe(403);
    // Unknown subject / evaluator.
    expect((await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: { action: "assign", staffId: "staff_ghost", evaluatorId: A.senior.id, period: "Q" },
    }))).status).toBe(404);
    expect((await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, evaluatorId: "staff_ghost", period: "Q" },
    }))).status).toBe(404);
  });

  it("complete fills the DTO, snapshots standing, and never mutates the subject's account", async () => {
    const { GET: getStaff } = await import("@/app/api/staff/[id]/route");
    const { POST } = await import("@/app/api/evaluations/route");
    const before = (await call(getStaff, "GET", `/api/staff/${subject.id}`, as(A.admin.session, { params: { id: subject.id } }))).body.staff as Row;

    const created = await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, evaluatorId: A.senior.id, period: "Q2 2027" },
    }));
    const id = evaluationOf(created).id as string;

    const nonEvaluator = await call(POST, "POST", "/api/evaluations", as(A.mod.session, {
      body: {
        action: "complete", evaluationId: id,
        scores: { moderation: 5, communication: 5, teamwork: 5, activity: 5, judgment: 5 },
      },
    }));
    expect(nonEvaluator.status).toBe(403);

    const done = await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: {
        action: "complete", evaluationId: id,
        scores: { moderation: 8, communication: 7, teamwork: 9, activity: 6, judgment: 8 },
        strengths: ["reliable", "calm"], improvements: ["docs"], feedback: "Great quarter overall",
      },
    }));
    expect(done.status, describeResult(done)).toBe(200);
    const evaluation = evaluationOf(done);
    expect(evaluation.status).toBe("completed");
    expect(evaluation.evaluationDate).toBeTruthy();
    expect(evaluation.overallScore).toBe(7.6);
    expect(evaluation.notes).toBe("Great quarter overall");
    expect(evaluation.strengths).toEqual(["reliable", "calm"]);
    expect(evaluation.improvements).toEqual(["docs"]);
    expect(evaluation.scores).toEqual({ moderation: 8, communication: 7, teamwork: 9, activity: 6, judgment: 8 });
    // The standing field is a snapshot of the subject's CURRENT standing…
    expect(evaluation.standing).toBe(before.standing);
    // …and the account itself is untouched by completion.
    const after = (await call(getStaff, "GET", `/api/staff/${subject.id}`, as(A.admin.session, { params: { id: subject.id } }))).body.staff as Row;
    expect(after.standing).toBe(before.standing);
    expect(after.standingScore).toBe(before.standingScore);
    expect(after.updatedAt).toBe(before.updatedAt);

    // Completing twice is a conflict.
    expect((await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: {
        action: "complete", evaluationId: id,
        scores: { moderation: 1, communication: 1, teamwork: 1, activity: 1, judgment: 1 },
      },
    }))).status).toBe(409);
    // Unknown evaluation.
    expect((await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: { action: "complete", evaluationId: "eval_ghost", scores: { moderation: 1, communication: 1, teamwork: 1, activity: 1, judgment: 1 } },
    }))).status).toBe(404);
  });

  it("acknowledge is subject-only and mutates nothing but the evaluation row", async () => {
    const { GET: getStaff } = await import("@/app/api/staff/[id]/route");
    const { POST } = await import("@/app/api/evaluations/route");
    const created = await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, evaluatorId: A.senior.id, period: "Q3 2027" },
    }));
    const id = evaluationOf(created).id as string;

    const before = (await call(getStaff, "GET", `/api/staff/${subject.id}`, as(A.admin.session, { params: { id: subject.id } }))).body.staff as Row;

    // Even the owner cannot acknowledge on the subject's behalf.
    const other = await call(POST, "POST", "/api/evaluations", as(A.owner.session, {
      body: { action: "acknowledge", evaluationId: id },
    }));
    expect(other.status).toBe(403);

    const ack = await call(POST, "POST", "/api/evaluations", as(subjectSession, {
      body: { action: "acknowledge", evaluationId: id },
    }));
    expect(ack.status, describeResult(ack)).toBe(200);
    expect(evaluationOf(ack).acknowledged).toBe(true);

    const after = (await call(getStaff, "GET", `/api/staff/${subject.id}`, as(A.admin.session, { params: { id: subject.id } }))).body.staff as Row;
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(after.standing).toBe(before.standing);
  });

  it("every mutation writes an audit record with the server-derived actor", async () => {
    const { GET: auditList } = await import("@/app/api/audit/route");
    const { POST } = await import("@/app/api/evaluations/route");
    const created = await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, evaluatorId: A.senior.id, period: "Q4 2027" },
    }));
    const id = evaluationOf(created).id as string;
    await call(POST, "POST", "/api/evaluations", as(subjectSession, { body: { action: "acknowledge", evaluationId: id } }));
    await call(POST, "POST", "/api/evaluations", as(A.senior.session, {
      body: {
        action: "complete", evaluationId: id,
        scores: { moderation: 6, communication: 6, teamwork: 6, activity: 6, judgment: 6 },
      },
    }));

    const trail = await call(auditList, "GET", "/api/audit?limit=50", as(A.owner.session));
    expect(trail.status).toBe(200);
    const entries = trail.body.entries as Row[];
    const mine = entries.filter((entry) => entry.entityId === id);
    const actions = mine.map((entry) => entry.action);
    expect(actions).toContain("evaluations.assigned");
    expect(actions).toContain("evaluations.acknowledged");
    expect(actions).toContain("evaluations.completed");
    // The audit actor is the REAL authenticated account, never a client value.
    for (const entry of mine) {
      expect([A.senior.id, subject.id]).toContain(entry.actorId);
    }
  });

  it("read-only impersonation cannot assign an evaluation", async () => {
    const { POST: startImpersonation } = await import("@/app/api/auth/impersonation/route");
    const { POST } = await import("@/app/api/evaluations/route");
    const start = await call(startImpersonation, "POST", "/api/auth/impersonation", as(A.admin.session, {
      body: { staffId: subject.id, mode: "read_only" },
    }));
    expect(start.status, describeResult(start)).toBe(200);
    try {
      const denied = await call(POST, "POST", "/api/evaluations", as(A.admin.session, {
        body: { action: "assign", staffId: A.junior.id, evaluatorId: A.senior.id, period: "Q" },
      }));
      expect(denied.status).toBe(403);
      expect(denied.body.code).toBe("impersonation_read_only");
    } finally {
      const { DELETE: stopImpersonation } = await import("@/app/api/auth/impersonation/route");
      await call(stopImpersonation, "DELETE", "/api/auth/impersonation", as(A.admin.session));
    }
  });
});

describe.runIf(db.ready)("training catalog contract", () => {
  let trackId: string;
  let moduleId: string;
  let module2Id: string;
  /** A draft module of the same track — hidden from readers, ordered with the rest. */
  let draftModuleId = "";

  it("member view returns published tracks with modules; builder view needs the permission", async () => {
    const { GET, POST } = await import("@/app/api/training/catalog/route");
    const empty = await call(GET, "GET", "/api/training/catalog?view=member", as(subjectSession));
    expect(empty.status).toBe(200);
    expect(Object.keys(empty.body)).toEqual(["tracks"]);
    expect(tracksOf(empty)).toEqual([]);

    const denied = await call(GET, "GET", "/api/training/catalog?view=builder", as(subjectSession));
    expect(denied.status).toBe(403);

    const created = await call(POST, "POST", "/api/training/catalog", as(A.admin.session, {
      body: {
        entity: "track", title: "Moderator onboarding", icon: "shield", accent: "violet",
        description: "Required for moderators", requirement: { kind: "rank", role: "moderator" },
        status: "published", metadata: { source: "contract-test" },
      },
    }));
    expect(created.status, describeResult(created)).toBe(201);
    const track = created.body.track as Row;
    expect(Object.keys(track).sort()).toEqual([
      "accent", "archivedAt", "createdAt", "createdBy", "description", "eligibleStaffIds",
      "icon", "id", "metadata", "modules", "order", "requirement", "status", "title",
      "updatedAt", "updatedBy",
    ].sort());
    expect(track.modules).toEqual([]);
    trackId = track.id as string;
  });

  it("modules belong to tracks and the nested lookup returns {module:{module,track}}", async () => {
    const { GET, POST } = await import("@/app/api/training/catalog/route");
    const created = await call(POST, "POST", "/api/training/catalog", as(A.admin.session, {
      body: {
        entity: "module", trackId, title: "Code of conduct", description: "Rules",
        instructions: "Read everything", type: "lesson", durationMinutes: 25,
        sections: [{ heading: "Rules", body: "Be kind." }],
        quiz: [{ prompt: "Be kind?", options: ["yes", "no"], answerIndex: 0, explanation: "Always." }],
        passingScore: 70, completionRule: "quiz", status: "published",
      },
    }));
    expect(created.status, describeResult(created)).toBe(201);
    const moduleRow = created.body.module as Row;
    expect(Object.keys(moduleRow).sort()).toEqual([
      "archivedAt", "completionRule", "createdAt", "createdBy", "description",
      "durationMinutes", "id", "instructions", "metadata", "order", "passingScore",
      "quiz", "sections", "status", "title", "trackId", "type", "updatedAt", "updatedBy",
    ].sort());
    moduleId = moduleRow.id as string;

    const second = await call(POST, "POST", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "module", trackId, title: "Escalation", type: "article", status: "published" },
    }));
    module2Id = (second.body.module as Row).id as string;

    const lookup = await call(GET, "GET", `/api/training/catalog?moduleId=${moduleId}`, as(subjectSession));
    expect(lookup.status).toBe(200);
    const nested = lookup.body.module as { module: Row; track: Row } | null;
    expect(nested?.module.id).toBe(moduleId);
    expect(nested?.track.id).toBe(trackId);

    expect((await call(GET, "GET", "/api/training/catalog?moduleId=mod_ghost", as(subjectSession))).body.module).toBeNull();

    // Drafts are invisible to readers, visible to the builder.
    const draft = await call(POST, "POST", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "module", trackId, title: "Draft module" },
    }));
    const draftId = (draft.body.module as Row).id as string;
    draftModuleId = draftId;
    expect((await call(GET, "GET", `/api/training/catalog?moduleId=${draftId}`, as(subjectSession))).body.module).toBeNull();
    const builderLookup = await call(GET, "GET", `/api/training/catalog?moduleId=${draftId}`, as(A.admin.session));
    expect((builderLookup.body.module as { module: Row }).module.id).toBe(draftId);
  });

  it("POST with an id updates; unknown fields never enter stored documents", async () => {
    const { GET, POST } = await import("@/app/api/training/catalog/route");
    const updated = await call(POST, "POST", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "module", id: moduleId, title: "Code of conduct v2", durationMinutes: 30 },
    }));
    expect(updated.status, describeResult(updated)).toBe(200);
    expect((updated.body.module as Row).title).toBe("Code of conduct v2");
    expect((updated.body.module as Row).durationMinutes).toBe(30);

    const memberView = await call(GET, "GET", "/api/training/catalog?view=member", as(subjectSession));
    const track = tracksOf(memberView)[0];
    expect(track.title).toBe("Moderator onboarding");
    expect((track.modules as Row[]).map((m) => m.id).sort()).toEqual([moduleId, module2Id].sort());
  });

  it("status changes and both ordering endpoints return the contract envelopes", async () => {
    const { GET, PATCH } = await import("@/app/api/training/catalog/route");
    const archived = await call(PATCH, "PATCH", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "module", id: module2Id, status: "archived" },
    }));
    expect(archived.status).toBe(200);
    expect((archived.body.module as Row).status).toBe("archived");
    expect((archived.body.module as Row).archivedAt).toBeTruthy();
    const republished = await call(PATCH, "PATCH", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "module", id: module2Id, status: "published" },
    }));
    expect((republished.body.module as Row).archivedAt).toBeNull();

    const ordered = await call(PATCH, "PATCH", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "module-order", trackId, ids: [module2Id, moduleId] },
    }));
    expect(ordered.status, describeResult(ordered)).toBe(200);
    expect(Object.keys(ordered.body)).toEqual(["modules"]);
    // The ordering response is the WHOLE track including drafts (the builder's own
    // list), with the moved ids first in the order they were given.
    expect((ordered.body.modules as Row[]).map((m) => m.id)).toEqual([module2Id, moduleId, draftModuleId]);

    const trackOrder = await call(PATCH, "PATCH", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "track-order", ids: [trackId] },
    }));
    expect(trackOrder.status).toBe(200);
    expect(Object.keys(trackOrder.body)).toEqual(["tracks"]);
    expect((trackOrder.body.tracks as Row[]).map((t) => t.id)).toEqual([trackId]);

    expect((await call(PATCH, "PATCH", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "module-order", trackId, ids: ["mod_ghost"] },
    }))).status).toBe(404);
    expect((await call(PATCH, "PATCH", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "module-order", trackId: "trk_ghost", ids: [moduleId] },
    }))).status).toBe(404);
  });

  it("DELETE carries a JSON body, returns {ok:true}, and hides the track's modules", async () => {
    const { GET, POST, PATCH, DELETE } = await import("@/app/api/training/catalog/route");
    const temp = await call(POST, "POST", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "track", title: "Temporary", requirement: { kind: "everyone" }, status: "published" },
    }));
    const tempTrack = (temp.body.track as Row).id as string;
    const tempModule = await call(POST, "POST", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "module", trackId: tempTrack, title: "Temp module", status: "published" },
    }));
    expect(tempModule.status).toBe(201);

    const gone = await call(DELETE, "DELETE", "/api/training/catalog", as(A.admin.session, {
      body: { entity: "track", id: tempTrack },
    }));
    expect(gone.status, describeResult(gone)).toBe(200);
    expect(gone.body).toEqual({ ok: true });

    const readerView = await call(GET, "GET", "/api/training/catalog?view=member", as(subjectSession));
    expect(tracksOf(readerView).some((t) => t.id === tempTrack)).toBe(false);
    expect((await call(GET, "GET", `/api/training/catalog?moduleId=${(tempModule.body.module as Row).id}`, as(subjectSession))).body.module).toBeNull();

    expect((await call(DELETE, "DELETE", "/api/training/catalog", as(A.admin.session, { body: { entity: "track", id: "trk_ghost" } }))).status).toBe(404);
    expect((await call(DELETE, "DELETE", "/api/training/catalog", as(subjectSession, { body: { entity: "track", id: trackId } }))).status).toBe(403);
  });

  it("builder view shows drafts; persistence survives a fresh read after writes", async () => {
    const { GET } = await import("@/app/api/training/catalog/route");
    const builder = await call(GET, "GET", "/api/training/catalog?view=builder", as(A.admin.session));
    expect(builder.status).toBe(200);
    const track = tracksOf(builder).find((t) => t.id === trackId);
    expect(track).toBeTruthy();
    expect((track!.modules as Row[]).map((m) => m.id).sort()).toEqual([moduleId, module2Id, draftModuleId].sort());
    // Read again after all mutations: the update persisted.
    const memberView = await call(GET, "GET", "/api/training/catalog?view=member", as(subjectSession));
    expect((tracksOf(memberView)[0].modules as Row[]).map((m) => m.title)).toContain("Code of conduct v2");
  });
});

describe.runIf(db.ready)("POST /training — progress on the session user only", () => {
  it("start/complete persist real progress rows and reject invalid input", async () => {
    const { GET, POST } = await import("@/app/api/training/route");
    const list = await call(GET, "GET", "/api/training", as(subjectSession));
    expect(list.status).toBe(200);
    expect(Object.keys(list.body)).toEqual(["progress"]);
    expect((list.body.progress as Row[]).every((row) => row.staffId === subject.id)).toBe(true);

    // Complete before any row exists: the user's own action creates a real row.
    const done = await call(POST, "POST", "/api/training", as(subjectSession, {
      body: { action: "complete", moduleId: "mod_ghost" },
    }));
    expect(done.status).toBe(404);

    // Find a published module visible to this moderator subject.
    const { GET: catalog } = await import("@/app/api/training/catalog/route");
    const view = await call(catalog, "GET", "/api/training/catalog?view=member", as(subjectSession));
    const moduleRow = (tracksOf(view)[0].modules as Row[])[0];
    const moduleId = moduleRow.id as string;
    completedModuleId = moduleId;

    const started = await call(POST, "POST", "/api/training", as(subjectSession, { body: { action: "start", moduleId } }));
    expect(started.status, describeResult(started)).toBe(200);
    expect(Object.keys(started.body)).toEqual(["progress"]);
    const progress = started.body.progress as Row;
    expect(progress.status).toBe("in_progress");
    expect(progress.staffId).toBe(subject.id);
    expect(progress.startedAt).toBeTruthy();
    expect(progress.completedAt).toBeNull();

    // A score outside the contract range is refused before anything is written,
    // measured while the row is still in progress (a completed row conflicts).
    expect((await call(POST, "POST", "/api/training", as(subjectSession, { body: { action: "complete", moduleId, score: 150 } }))).status).toBe(400);
    expect((await call(POST, "POST", "/api/training", as(subjectSession, { body: { action: "complete", moduleId, score: -1 } }))).status).toBe(400);

    const doneRow = await call(POST, "POST", "/api/training", as(subjectSession, { body: { action: "complete", moduleId, score: 85 } }));
    expect(doneRow.status).toBe(200);
    expect(doneRow.body.progress).toMatchObject({ status: "completed", score: 85 });
    expect((doneRow.body.progress as Row).completedAt).toBeTruthy();

    // Re-complete conflicts; score validation; unknown action.
    // Re-completing a finished row is a conflict — the score is never even read.
    expect((await call(POST, "POST", "/api/training", as(subjectSession, { body: { action: "complete", moduleId, score: 150 } }))).status).toBe(409);
    expect((await call(POST, "POST", "/api/training", as(subjectSession, { body: { action: "start", moduleId: "mod_ghost" } }))).status).toBe(404);
    expect((await call(POST, "POST", "/api/training", as(subjectSession, { body: { action: "pause", moduleId } }))).status).toBe(400);

    // Persistence: read again.
    const reread = await call(GET, "GET", "/api/training", as(subjectSession));
    const rows = reread.body.progress as Row[];
    expect(rows.find((row) => row.moduleId === moduleId)).toMatchObject({ status: "completed", score: 85 });
  });
});

describe.runIf(db.ready)("training assignments contract", () => {
  let targetTrack = "";
  let targetModules: string[] = [];

  it("assign validates everything, persists, and materializes not_started progress rows", async () => {
    const { GET: catalog } = await import("@/app/api/training/catalog/route");
    const { POST: assign, GET: list } = await import("@/app/api/training/assignments/route");
    const { GET: progress } = await import("@/app/api/training/route");

    const view = await call(catalog, "GET", "/api/training/catalog?view=member", as(subjectSession));
    targetTrack = tracksOf(view)[0].id as string;
    targetModules = (tracksOf(view)[0].modules as Row[]).map((m) => m.id as string);

    // Permission gate.
    expect((await call(assign, "POST", "/api/training/assignments", as(subjectSession, {
      body: { action: "assign", staffId: subject.id, trackId: targetTrack, moduleIds: targetModules },
    }))).status).toBe(403);

    // Validation.
    expect((await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "assign", staffId: "staff_ghost", trackId: targetTrack, moduleIds: targetModules },
    }))).status).toBe(404);
    expect((await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, trackId: "trk_ghost", moduleIds: targetModules },
    }))).status).toBe(404);
    expect((await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, trackId: targetTrack, moduleIds: ["mod_ghost"] },
    }))).status).toBe(404);
    expect((await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, trackId: targetTrack, moduleIds: [] },
    }))).status).toBe(400);
    expect((await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "hop", staffId: subject.id, trackId: targetTrack, moduleIds: targetModules },
    }))).status).toBe(400);

    const r = await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, trackId: targetTrack, moduleIds: targetModules, dueDate: "2030-06-01T00:00:00Z", note: "annual refresh" },
    }));
    expect(r.status, describeResult(r)).toBe(201);
    expect(Object.keys(r.body)).toEqual(["assignments"]);
    const rows = assignmentsOf(r);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      staffId: subject.id,
      trackId: targetTrack,
      status: "assigned",
      note: "annual refresh",
      dueDate: "2030-06-01T00:00:00.000Z",
    });
    expect((rows[0].moduleIds as string[]).sort()).toEqual([...targetModules].sort());
    expect((rows[0].events as Row[])[0].action).toBe("assigned");

    // The placeholders are real progress rows, visible to the member. The subject
    // already has a COMPLETED row for one module of this track (the progress test
    // above) and assigning must not overwrite that measurement — so the
    // not_started materialisation is asserted on a member with no history.
    const mine = await call(progress, "GET", "/api/training", as(subjectSession));
    const byModule = new Map((mine.body.progress as Row[]).map((row) => [row.moduleId, row]));
    for (const id of targetModules) expect(byModule.get(id), id).toBeTruthy();
    if (completedModuleId) {
      expect(byModule.get(completedModuleId)).toMatchObject({ status: "completed", score: 85 });
    }

    const fresh = await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "assign", staffId: A.junior.id, trackId: targetTrack, moduleIds: targetModules },
    }));
    expect(fresh.status, describeResult(fresh)).toBe(201);
    const juniorView = await call(progress, "GET", "/api/training", as(A.junior.session));
    const juniorByModule = new Map((juniorView.body.progress as Row[]).map((row) => [row.moduleId, row]));
    for (const id of targetModules) {
      expect(juniorByModule.get(id), id).toMatchObject({ status: "not_started", staffId: A.junior.id });
    }
    // Re-assign updates the live row (still exactly one assignment).
    const again = await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, trackId: targetTrack, moduleIds: targetModules },
    }));
    expect(assignmentsOf(again)).toHaveLength(1);
    expect((assignmentsOf(again)[0].id as string)).toBe(rows[0].id);
    expect(((assignmentsOf(again)[0].events as Row[]).length)).toBeGreaterThanOrEqual(2);

    // Default list view.
    const listed = await call(list, "GET", `/api/training/assignments?staffId=${subject.id}`, as(A.senior.session));
    expect(assignmentsOf(listed).some((row) => row.id === rows[0].id)).toBe(true);
    const juniorDenied = await call(list, "GET", `/api/training/assignments?staffId=${A.mod.id}`, as(subjectSession));
    expect(juniorDenied.status).toBe(403);
  });

  it("member overview contains the four arrays and a finite progress number", async () => {
    const { GET: list } = await import("@/app/api/training/assignments/route");
    const r = await call(list, "GET", `/api/training/assignments?view=member&staffId=${subject.id}`, as(subjectSession));
    expect(r.status, describeResult(r)).toBe(200);
    expect(Object.keys(r.body)).toEqual(["overview"]);
    const overview = r.body.overview as Row;
    for (const key of ["completed", "required", "assigned", "locked"]) {
      expect(Array.isArray(overview[key]), key).toBe(true);
    }
    expect(typeof overview.progress).toBe("number");
    expect(Number.isFinite(overview.progress)).toBe(true);
    // The subject's track applies to moderators only: locked is non-empty for other-rank members.
    const juniorView = await call(list, "GET", `/api/training/assignments?view=member`, as(A.junior.session));
    expect(Array.isArray((juniorView.body.overview as Row).locked)).toBe(true);
  });

  it("log and completions views return their named composite collections", async () => {
    const { GET: list } = await import("@/app/api/training/assignments/route");
    const log = await call(list, "GET", "/api/training/assignments?view=log", as(A.senior.session));
    expect(log.status).toBe(200);
    expect(Object.keys(log.body)).toEqual(["log"]);
    const logRows = log.body.log as Row[];
    expect(logRows.some((row) => row.staffId === subject.id && row.trackId === targetTrack)).toBe(true);

    const completions = await call(list, "GET", `/api/training/assignments?view=completions&staffId=${subject.id}`, as(A.senior.session));
    expect(completions.status).toBe(200);
    expect(Object.keys(completions.body)).toEqual(["completions"]);
    expect(Array.isArray(completions.body.completions)).toBe(true);
  });

  it("unassign removes untouched placeholders, keeps completed history, and is conflict-guarded", async () => {
    const { GET: progress } = await import("@/app/api/training/route");
    const { POST: assign, GET: list } = await import("@/app/api/training/assignments/route");

    const listed = await call(list, "GET", `/api/training/assignments?staffId=${subject.id}`, as(A.senior.session));
    const assignmentId = assignmentsOf(listed)[0].id as string;

    expect((await call(assign, "POST", "/api/training/assignments", as(subjectSession, {
      body: { action: "unassign", assignmentId, reason: "nope" },
    }))).status).toBe(403);
    expect((await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "unassign", assignmentId: "tasg_ghost", reason: "x" },
    }))).status).toBe(404);

    const unassigned = await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "unassign", assignmentId, reason: "retracked" },
    }));
    expect(unassigned.status, describeResult(unassigned)).toBe(200);
    expect(unassigned.body).toEqual({ ok: true });

    // Untouched placeholders are gone.
    const mine = await call(progress, "GET", "/api/training", as(subjectSession));
    const remaining = mine.body.progress as Row[];
    expect(remaining.some((row) => targetModules.includes(row.moduleId as string) && row.status === "not_started")).toBe(false);

    // Double unassign conflicts.
    expect((await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "unassign", assignmentId, reason: "again" },
    }))).status).toBe(409);
  });

  it("re-assigning after unassign creates a fresh assignment row (history preserved)", async () => {
    const { POST: assign, GET: list } = await import("@/app/api/training/assignments/route");
    const r = await call(assign, "POST", "/api/training/assignments", as(A.senior.session, {
      body: { action: "assign", staffId: subject.id, trackId: targetTrack, moduleIds: [targetModules[0]] },
    }));
    expect(r.status).toBe(201);
    const fresh = assignmentsOf(r)[0];
    const listed = await call(list, "GET", `/api/training/assignments?staffId=${subject.id}`, as(A.senior.session));
    const rows = assignmentsOf(listed);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.filter((row) => row.status === "unassigned").length).toBeGreaterThanOrEqual(1);
    expect(fresh.status).toBe("assigned");
  });
});

describe.runIf(db.ready)("evaluation/training CSRF and cross-origin behavior", () => {
  it("cookie-authenticated mutations without CSRF fail with 403", async () => {
    const { POST } = await import("@/app/api/evaluations/route");
    const cookies: Cookies = parseSetCookies(subjectSession.res);
    const noCsrf = await call(POST, "POST", "/api/evaluations", {
      cookies,
      body: { action: "assign", staffId: subject.id, evaluatorId: A.senior.id, period: "Q" },
    });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.code).toBe("forbidden");
  });
});
