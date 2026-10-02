/**
 * Strict unit contract tests for the evaluation and training DTO/serialization
 * layer. These run WITHOUT MongoDB: they pin the exact request/response field
 * sets the frontend contract requires (frontendcontract §5, §10.4, §10.8), so
 * a legacy envelope (e.g. `items`) or an out-of-contract field can never ship
 * silently.
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/errors";
import {
  EVALUATION_CRITERIA,
  evaluationDto,
  overallScoreOf,
  parseScores,
} from "@/lib/evaluation-dto";
import {
  assignmentDto,
  isTrackApplicable,
  moduleDto,
  parseMetadata,
  parseQuiz,
  parseRequirement,
  parseSections,
  parseStringArray,
  progressDto,
  trackDto,
} from "@/lib/training-dto";

const EVALUATION_KEYS = [
  "acknowledged", "createdAt", "evaluationDate", "evaluatorId", "id", "improvements",
  "nextEvaluationDate", "notes", "overallScore", "period", "scores", "standing",
  "status", "strengths", "staffId", "updatedAt",
].sort();

const TRACK_KEYS = [
  "accent", "archivedAt", "createdAt", "createdBy", "description", "eligibleStaffIds",
  "icon", "id", "metadata", "modules", "order", "requirement", "status", "title",
  "updatedAt", "updatedBy",
].sort();

const MODULE_KEYS = [
  "archivedAt", "completionRule", "createdAt", "createdBy", "description",
  "durationMinutes", "id", "instructions", "metadata", "order", "passingScore",
  "quiz", "sections", "status", "title", "trackId", "type", "updatedAt", "updatedBy",
].sort();

const PROGRESS_KEYS = [
  "assignedBy", "completedAt", "dueDate", "id", "moduleId", "score", "startedAt",
  "status", "staffId",
].sort();

const ASSIGNMENT_KEYS = [
  "assignedAt", "assignedBy", "completedAt", "dueDate", "events", "id",
  "moduleIds", "note", "status", "staffId", "trackId", "unassignedAt",
  "unassignedBy", "unassignReason",
].sort();

describe("evaluation DTO", () => {
  const row = {
    id: "eval_1",
    staffId: "staff_a",
    evaluatorId: "staff_b",
    period: "Q4 2026",
    status: "completed" as const,
    dueAt: new Date("2026-12-01T00:00:00Z"),
    evaluationDate: new Date("2026-10-01T12:00:00Z"),
    scores: { moderation: 8, communication: 7, teamwork: 9, activity: 6, judgment: 8 },
    overallScore: 7.6,
    standing: "good",
    strengths: ["reliable"],
    improvements: [],
    notes: "Solid",
    nextEvaluationDate: new Date("2027-01-01T00:00:00Z"),
    acknowledged: true,
    acknowledgedAt: new Date("2026-10-02T00:00:00Z"),
    archivedAt: null,
    createdAt: new Date("2026-09-01T00:00:00Z"),
    updatedAt: new Date("2026-10-02T00:00:00Z"),
    createdBy: "staff_b",
    updatedBy: "staff_b",
  };

  it("exposes exactly the contract fields — no legacy keys, no internal diagnostics", () => {
    const dto = evaluationDto(row as never);
    expect(Object.keys(dto).sort()).toEqual(EVALUATION_KEYS);
    // `dueAt` is internal scheduling data and must not leak into the response.
    expect("dueAt" in dto).toBe(false);
    expect("archivedAt" in dto).toBe(false);
  });

  it("serializes dates as ISO strings and keeps nulls for unscheduled data", () => {
    const scheduled = evaluationDto({
      ...row,
      status: "scheduled",
      evaluationDate: null,
      scores: { moderation: null, communication: null, teamwork: null, activity: null, judgment: null },
      overallScore: null,
      standing: null,
      acknowledged: false,
      acknowledgedAt: null,
    } as never);
    expect(scheduled.status).toBe("scheduled");
    expect(scheduled.evaluationDate).toBeNull();
    expect(scheduled.scores).toEqual({
      moderation: null, communication: null, teamwork: null, activity: null, judgment: null,
    });
    expect(scheduled.overallScore).toBeNull();
    expect(scheduled.standing).toBeNull();
    expect(new Date(scheduled.createdAt).toISOString()).toBe(scheduled.createdAt);
  });

  it("always returns the five criteria keys", () => {
    expect(EVALUATION_CRITERIA).toEqual([
      "moderation", "communication", "teamwork", "activity", "judgment",
    ]);
  });
});

describe("evaluation `complete` input parsing", () => {
  const valid = { moderation: 8, communication: 7.5, teamwork: 9, activity: 6, judgment: 8 };

  it("accepts the five numeric criteria", () => {
    expect(parseScores(valid)).toEqual(valid);
  });

  it("rejects missing, non-numeric, out-of-range and unknown criteria", () => {
    for (const bad of [
      undefined,
      {},
      { ...valid, moderation: "8" },
      { ...valid, teamwork: Number.NaN },
      { ...valid, judgment: 101 },
      { ...valid, activity: -1 },
      { ...valid, extra: 1 },
      [1, 2, 3],
      "scores",
      null,
    ]) {
      expect(() => parseScores(bad), JSON.stringify(bad)).toThrowError(ApiError);
    }
  });

  it("computes the overall score as the one-decimal mean", () => {
    expect(overallScoreOf(parseScores(valid))).toBe(7.7);
    expect(overallScoreOf(parseScores({ ...valid, moderation: 10, communication: 10, teamwork: 10, activity: 10, judgment: 10 }))).toBe(10);
  });
});

describe("training DTOs", () => {
  const trackRow = {
    id: "trk_1",
    title: "Onboarding",
    icon: "rocket",
    accent: "violet",
    description: "Get started",
    requirement: { kind: "rank", role: "moderator" },
    eligibleStaffIds: ["staff_x"],
    status: "published" as const,
    order: 2,
    metadata: { intro: true },
    archivedAt: null,
    createdAt: new Date("2026-09-01T00:00:00Z"),
    createdBy: "staff_b",
    updatedAt: new Date("2026-09-02T00:00:00Z"),
    updatedBy: "staff_b",
  };
  const moduleRow = {
    id: "mod_1",
    trackId: "trk_1",
    order: 1,
    title: "Intro",
    description: "First module",
    instructions: "Read carefully",
    type: "lesson" as const,
    durationMinutes: 20,
    sections: [{ id: "sec_1", heading: "Welcome", body: "Hello" }],
    quiz: [{ id: "quiz_1", prompt: "2+2?", options: ["3", "4"], answerIndex: 1, explanation: "obvious" }],
    passingScore: 70,
    completionRule: "quiz" as const,
    status: "published" as const,
    metadata: {},
    archivedAt: null,
    createdAt: new Date("2026-09-01T00:00:00Z"),
    createdBy: "staff_b",
    updatedAt: new Date("2026-09-02T00:00:00Z"),
    updatedBy: "staff_b",
  };

  it("track DTO exposes exactly the contract fields including modules[]", () => {
    const dto = trackDto(trackRow as never, [moduleRow as never]);
    expect(Object.keys(dto).sort()).toEqual(TRACK_KEYS);
    expect(dto.modules.map((m) => m.id)).toEqual(["mod_1"]);
    expect(dto.requirement).toEqual({ kind: "rank", role: "moderator" });
    expect(dto.archivedAt).toBeNull();
  });

  it("module DTO exposes exactly the contract fields", () => {
    const dto = moduleDto(moduleRow as never);
    expect(Object.keys(dto).sort()).toEqual(MODULE_KEYS);
    expect(dto.sections).toEqual([{ id: "sec_1", heading: "Welcome", body: "Hello" }]);
    expect(dto.quiz).toEqual([{ id: "quiz_1", prompt: "2+2?", options: ["3", "4"], answerIndex: 1, explanation: "obvious" }]);
  });

  it("progress DTO exposes exactly the contract fields with nulls preserved", () => {
    const dto = progressDto({
      id: "tprg_1",
      staffId: "staff_a",
      moduleId: "mod_1",
      status: "in_progress",
      score: null,
      startedAt: new Date("2026-09-05T00:00:00Z"),
      completedAt: null,
      assignedBy: "staff_c",
      dueDate: new Date("2026-10-01T00:00:00Z"),
      createdAt: new Date("2026-09-01T00:00:00Z"),
      updatedAt: new Date("2026-09-05T00:00:00Z"),
    } as never);
    expect(Object.keys(dto).sort()).toEqual(PROGRESS_KEYS);
    expect(dto.score).toBeNull();
    expect(dto.completedAt).toBeNull();
    expect(dto.dueDate).toBe("2026-10-01T00:00:00.000Z");
  });

  it("assignment DTO exposes exactly the contract fields", () => {
    const dto = assignmentDto({
      id: "tasg_1",
      staffId: "staff_a",
      trackId: "trk_1",
      moduleIds: ["mod_1", "mod_2"],
      assignedBy: "staff_c",
      assignedAt: new Date("2026-09-01T00:00:00Z"),
      dueDate: null,
      note: null,
      status: "assigned",
      completedAt: null,
      unassignedBy: null,
      unassignedAt: null,
      unassignReason: null,
      events: [{ id: "ev_1", action: "assigned", at: new Date("2026-09-01T00:00:00Z"), by: "staff_c", note: null }],
      createdAt: new Date("2026-09-01T00:00:00Z"),
      updatedAt: new Date("2026-09-01T00:00:00Z"),
      createdBy: "staff_c",
      updatedBy: "staff_c",
    } as never);
    expect(Object.keys(dto).sort()).toEqual(ASSIGNMENT_KEYS);
    expect(dto.events).toEqual([
      { id: "ev_1", action: "assigned", at: "2026-09-01T00:00:00.000Z", by: "staff_c", note: null },
    ]);
  });
});

describe("training input parsers", () => {
  it("requirement accepts everyone or a valid rank", () => {
    expect(parseRequirement({ kind: "everyone" })).toEqual({ kind: "everyone" });
    expect(parseRequirement({ kind: "rank", role: "admin" })).toEqual({ kind: "rank", role: "admin" });
    for (const bad of [undefined, {}, { kind: "rank" }, { kind: "rank", role: "owner " }, { kind: "rank", role: "supreme" }, { kind: "other" }]) {
      expect(() => parseRequirement(bad), JSON.stringify(bad)).toThrowError(ApiError);
    }
  });

  it("sections and quiz are strictly shaped", () => {
    const sections = parseSections([{ heading: "H", body: "B" }]);
    expect(sections).toHaveLength(1);
    expect(sections[0].id).toBeTruthy();
    const quiz = parseQuiz([{ prompt: "P?", options: ["a", "b"], answerIndex: 1 }]);
    expect(quiz[0].answerIndex).toBe(1);
    for (const bad of [
      { prompt: "P?", options: ["a"], answerIndex: 5 },
      { prompt: "P?", options: "ab", answerIndex: 0 },
      "nope",
      [{ heading: "H" }],
    ]) {
      const isSection = !JSON.stringify(bad).includes("answerIndex");
      expect(() => (isSection ? parseSections(bad) : parseQuiz(bad)), JSON.stringify(bad)).toThrowError(ApiError);
    }
  });

  it("string arrays and metadata are bounded", () => {
    expect(parseStringArray(["a", "b"], "ids", 10)).toEqual(["a", "b"]);
    expect(parseStringArray(undefined, "ids", 10)).toEqual([]);
    expect(() => parseStringArray("a", "ids", 10)).toThrowError(ApiError);
    expect(() => parseStringArray([1], "ids", 10)).toThrowError(ApiError);
    expect(() => parseStringArray(["a", "b"], "ids", 1)).toThrowError(ApiError);
    expect(parseMetadata(undefined)).toEqual({});
    expect(() => parseMetadata([1])).toThrowError(ApiError);
    expect(() => parseMetadata(Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, 1])))).toThrowError(ApiError);
  });
});

describe("track applicability (required/locked derivation)", () => {
  const base = { status: "published" as const, eligibleStaffIds: [] as string[] };

  it("everyone-tracks apply to all ranks; rank-tracks only to that rank", () => {
    expect(isTrackApplicable({ ...base, requirement: { kind: "everyone" } }, "s1", "junior_mod")).toBe(true);
    expect(
      isTrackApplicable({ ...base, requirement: { kind: "rank", role: "admin" } }, "s1", "junior_mod"),
    ).toBe(false);
    expect(
      isTrackApplicable({ ...base, requirement: { kind: "rank", role: "admin" } }, "s1", "admin"),
    ).toBe(true);
  });

  it("eligibleStaffIds override the rank gate; drafts and archived tracks apply to nobody", () => {
    expect(
      isTrackApplicable({ ...base, requirement: { kind: "rank", role: "admin" }, eligibleStaffIds: ["s1"] }, "s1", "junior_mod"),
    ).toBe(true);
    expect(
      isTrackApplicable({ status: "draft", requirement: { kind: "everyone" }, eligibleStaffIds: [] }, "s1", "admin"),
    ).toBe(false);
  });
});
