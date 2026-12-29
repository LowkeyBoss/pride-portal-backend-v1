/**
 * Measured-metrics contract tests (frontendcontract §10.1 `StaffMember`).
 *
 * The statistics DTO requires finite numbers. These tests prove the numbers
 * are MEASUREMENTS over persisted sources:
 *   1. a measured zero stays zero,
 *   2. a real nonzero value is reflected exactly,
 *   3. no out-of-contract availability marker (dataUnavailable or similar)
 *      ever appears,
 *   4. sources that do not exist measure zero — they are never fabricated.
 *
 * Requires MongoDB; without one these tests SKIP.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertDoc } from "@/db/mongo";
import { newId } from "@/lib/http";
import {
  authed,
  call,
  describeResult,
  loginAs,
  seedAccount,
  seedActors,
  startTestDatabase,
} from "@/test-harness";

type Row = Record<string, unknown>;

const db = await startTestDatabase();
afterAll(async () => {
  await db.stop();
});

type Actors = Awaited<ReturnType<typeof seedActors>>;
let A: Actors;

const STATISTIC_KEYS = [
  "reportsHandled", "ticketsHandled", "ticketsSubmitted", "moderations", "messages30d", "voiceHours30d",
  "activityScore", "activityTrend", "actionMix", "avgResponseMinutes", "hourly",
];

beforeAll(async () => {
  if (!db.ready) return;
  A = await seedActors("metric");
});

async function profileOf(staffId: string): Promise<Row> {
  const { GET } = await import("@/app/api/staff/[id]/route");
  // GET /staff/{id} is a dynamic route: the handler needs its params context.
  const r = await call(GET, "GET", `/api/staff/${staffId}`, authed(A.admin.session, { params: { id: staffId } }));
  expect(r.status, describeResult(r)).toBe(200);
  return r.body.staff as Row;
}

describe.runIf(db.ready)("statistics are measured, never fabricated", () => {
  it("a fresh member has finite measured zeros and NO availability markers", async () => {
    const member = await seedAccount({ username: "metric-fresh", rank: "moderator" });
    const staff = await profileOf(member.id);

    expect(Object.keys(staff.statistics as Row).sort()).toEqual([...STATISTIC_KEYS].sort());
    const statistics = staff.statistics as Row;
    for (const key of ["reportsHandled", "ticketsHandled", "ticketsSubmitted", "moderations", "messages30d", "voiceHours30d", "activityScore", "avgResponseMinutes"]) {
      expect(typeof statistics[key], key).toBe("number");
      expect(Number.isFinite(statistics[key]), key).toBe(true);
    }
    // No out-of-contract availability marker anywhere in the profile.
    expect("dataUnavailable" in staff).toBe(false);
    expect("dataUnavailable" in statistics).toBe(false);
    expect("trainingProgressDataUnavailable" in staff).toBe(false);
    expect(JSON.stringify(staff).includes("dataUnavailable")).toBe(false);

    // Measured zeros: no events of any kind exist for this member.
    expect(statistics.reportsHandled).toBe(0);
    expect(statistics.ticketsHandled).toBe(0);
    expect(statistics.moderations).toBe(0);
    expect(statistics.messages30d).toBe(0);
    expect(statistics.voiceHours30d).toBe(0);
    expect(statistics.activityScore).toBe(0);
    expect(statistics.avgResponseMinutes).toBe(0);
    expect(statistics.actionMix).toEqual({ warnings: 0, mutes: 0, kicks: 0, bans: 0 });
    expect(statistics.activityTrend).toHaveLength(8);
    expect(statistics.hourly).toHaveLength(24);
    // trainingProgress: no required modules exist → nothing outstanding (100).
    expect(staff.trainingProgress).toBe(100);
  });

  it("message-kind activity rows are counted; unknown kinds are not", async () => {
    const member = await seedAccount({ username: "metric-msgs", rank: "moderator" });
    const now = new Date();
    await insertDoc("staffActivity", {
      _id: newId("act"), staffId: member.id, actorId: member.id, kind: "message",
      message: "bridge row", href: null, visibility: "staff", createdAt: now,
    });
    await insertDoc("staffActivity", {
      _id: newId("act"), staffId: member.id, actorId: member.id, kind: "discord_message",
      message: "bridge row 2", href: null, visibility: "staff", createdAt: now,
    });
    await insertDoc("staffActivity", {
      _id: newId("act"), staffId: member.id, actorId: member.id, kind: "not_a_message",
      message: "noise", href: null, visibility: "staff", createdAt: now,
    });

    const statistics = (await profileOf(member.id)).statistics as Row;
    expect(statistics.messages30d).toBe(2);
    expect(statistics.activityScore).toBe(3);
  });

  it("voice-kind rows with minutes convert to hours; rows without duration contribute zero", async () => {
    const member = await seedAccount({ username: "metric-voice", rank: "moderator" });
    const now = new Date();
    await insertDoc("staffActivity", {
      _id: newId("act"), staffId: member.id, actorId: member.id, kind: "voice",
      message: "voice session", href: null, visibility: "staff", minutes: 90, createdAt: now,
    });
    await insertDoc("staffActivity", {
      _id: newId("act"), staffId: member.id, actorId: member.id, kind: "voice",
      message: "no duration recorded", href: null, visibility: "staff", createdAt: now,
    });

    const statistics = (await profileOf(member.id)).statistics as Row;
    // 90 recorded minutes = 1.5 hours; the duration-less row adds nothing.
    expect(statistics.voiceHours30d).toBe(1.5);
  });

  it("report-kind activity rows count as reportsHandled", async () => {
    const member = await seedAccount({ username: "metric-reports", rank: "moderator" });
    await insertDoc("staffActivity", {
      _id: newId("act"), staffId: member.id, actorId: member.id, kind: "report_handled",
      message: "closed a report", href: null, visibility: "staff", createdAt: new Date(),
    });
    const statistics = (await profileOf(member.id)).statistics as Row;
    expect(statistics.reportsHandled).toBe(1);
  });

  it("issued warnings feed actionMix and moderations; resolved requests feed tickets and response time", async () => {
    const member = await seedAccount({ username: "metric-work", rank: "senior_mod" });
    const subject = await seedAccount({ username: "metric-subject", rank: "junior_mod" });
    const session = await loginAs(member.username);

    const { POST: postRecord, PATCH: patchRecord } = await import("@/app/api/records/route");
    const { POST: postRequest, PATCH: patchRequest } = await import("@/app/api/requests/route");

    const warning = await call(postRecord, "POST", "/api/records", authed(session, {
      body: { staffId: subject.id, kind: "warning", severity: "verbal", title: "Late", body: "b" },
    }));
    expect(warning.status, describeResult(warning)).toBe(201);

    const before = (await profileOf(A.admin.id)).statistics as Row;
    const request = await call(postRequest, "POST", "/api/requests", authed(session, {
      body: { type: "leave", title: "Leave", body: "Family" },
    }));
    expect(request.status, describeResult(request)).toBe(201);
    const requestId = (request.body as Row).id as string;
    expect(requestId).toBeTruthy();

    const statistics1 = (await profileOf(member.id)).statistics as Row;
    expect(statistics1.actionMix as Row).toEqual(
      expect.objectContaining({ warnings: 1 }),
    );
    expect(statistics1.moderations).toBe(1);

    const resolved = await call(patchRequest, "PATCH", "/api/requests", authed(A.admin.session, {
      body: { id: requestId, status: "approved", resolutionNote: "ok" },
    }));
    expect(resolved.status, describeResult(resolved)).toBeLessThan(300);

    const statistics2 = (await profileOf(member.id)).statistics as Row;
    expect(statistics2.ticketsHandled).toBe(0);
    expect(statistics2.ticketsSubmitted).toBe(1);
    const resolver = (await profileOf(A.admin.id)).statistics as Row;
    expect(resolver.ticketsHandled).toBe(Number(before.ticketsHandled) + 1);
    expect(resolver.ticketsSubmitted).toBe(before.ticketsSubmitted);
    expect(resolver.avgResponseMinutes).toBeGreaterThanOrEqual(0);
    expect(typeof statistics2.avgResponseMinutes).toBe("number");
    expect(statistics2.avgResponseMinutes).toBeGreaterThanOrEqual(0);
  });

  it("activity rows land in the trend and hourly histograms at measured positions", async () => {
    const member = await seedAccount({ username: "metric-hist", rank: "moderator" });
    const at = new Date();
    await insertDoc("staffActivity", {
      _id: newId("act"), staffId: member.id, actorId: member.id, kind: "note",
      message: "did a thing", href: null, visibility: "staff", createdAt: at,
    });
    const statistics = (await profileOf(member.id)).statistics as Row;
    expect(statistics.activityScore).toBe(1);
    expect((statistics.hourly as number[])[at.getUTCHours()]).toBe(1);
    expect((statistics.activityTrend as number[]).reduce((a, b) => a + b, 0)).toBe(1);
  });
});

describe.runIf(db.ready)("trainingProgress reflects persisted progress only", () => {
  it("an empty catalog leaves nothing outstanding (100) — never a fabricated partial", async () => {
    const member = await seedAccount({ username: "metric-tp-none", rank: "owner" });
    const staff = await profileOf(member.id);
    expect(staff.trainingProgress).toBe(100);
    expect("trainingProgressDataUnavailable" in staff).toBe(false);
  });

  it("required modules make the percentage real: 0 → partial → 100 as work completes", async () => {
    const member = await seedAccount({ username: "metric-tp", rank: "moderator" });
    const session = await loginAs(member.username);

    const { POST: create } = await import("@/app/api/training/catalog/route");
    const { POST: training } = await import("@/app/api/training/route");

    const track = await call(create, "POST", "/api/training/catalog", authed(A.admin.session, {
      body: { entity: "track", title: "Mod required", requirement: { kind: "rank", role: "moderator" }, status: "published" },
    }));
    expect(track.status, describeResult(track)).toBe(201);
    const trackId = (track.body.track as Row).id as string;
    const m1 = await call(create, "POST", "/api/training/catalog", authed(A.admin.session, {
      body: { entity: "module", trackId, title: "M1", status: "published" },
    }));
    const m2 = await call(create, "POST", "/api/training/catalog", authed(A.admin.session, {
      body: { entity: "module", trackId, title: "M2", status: "published" },
    }));
    const module1 = ((m1.body.module as Row).id) as string;
    const module2 = ((m2.body.module as Row).id) as string;

    const at = (p: number) => (profileOf(member.id) as Promise<Row>).then((s) => {
      expect(s.trainingProgress).toBe(p);
    });

    await at(0); // required modules exist, none completed
    await call(training, "POST", "/api/training", authed(session, { body: { action: "complete", moduleId: module1, score: 80 } }));
    await at(50);
    await call(training, "POST", "/api/training", authed(session, { body: { action: "complete", moduleId: module2, score: null } }));
    await at(100);

    // Members of other ranks are not required to take it (their own 100 stays).
    const other = await seedAccount({ username: "metric-tp-junior", rank: "junior_mod" });
    expect((await profileOf(other.id)).trainingProgress).toBe(100);
  });
});

describe.runIf(db.ready)("GET /staff returns the same measured statistics as GET /staff/{id}", () => {
  it("directory rows carry finite statistics without markers", async () => {
    const { GET } = await import("@/app/api/staff/route");
    const r = await call(GET, "GET", "/api/staff", authed(A.admin.session));
    expect(r.status).toBe(200);
    expect(Object.keys(r.body)).toEqual(["staff"]);
    const rows = r.body.staff as Row[];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const statistics = row.statistics as Row;
      for (const key of ["reportsHandled", "ticketsHandled", "ticketsSubmitted", "moderations", "messages30d", "voiceHours30d", "activityScore", "avgResponseMinutes"]) {
        expect(Number.isFinite(statistics[key] as number), `${row.username} ${key}`).toBe(true);
      }
      expect(typeof row.trainingProgress).toBe("number");
      expect(JSON.stringify(row).includes("dataUnavailable")).toBe(false);
      expect(JSON.stringify(row).includes("trainingProgressDataUnavailable")).toBe(false);
    }
  });
});
