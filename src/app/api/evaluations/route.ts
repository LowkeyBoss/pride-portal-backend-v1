import { utcDay } from "@/lib/dates";
import {
  findMany,
  findOne,
  insertDoc,
  findOneAndUpdateGet,
  withTransaction,
  updateById,
  type EvaluationDoc,
  type EvaluationScheduleDoc,
  type StaffAccountDoc,
} from "@/db";
import type { Filter } from "mongodb";
import { ApiError, optionalDay, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission, type Actor } from "@/lib/auth";
import { assertCanActOnStaff, audit, notifyStaff, recordActivity } from "@/lib/services";
import {
  evaluationDto,
  overallScoreOf,
  parseScores,
} from "@/lib/evaluation-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `GET /evaluations` → `{evaluations: [Evaluation]}` (frontendcontract §5).
 * `?staffId=` narrows to one member; without `view:evaluations_all` the caller
 * only ever sees their own rows.
 */
export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:evaluations");
  const staffId = new URL(req.url).searchParams.get("staffId");
  const canSeeAll = actor.permissions.has("view:evaluations_all");
  if (staffId && staffId !== actor.account.id && !canSeeAll) {
    throw new ApiError("forbidden", "Missing required permission: view:evaluations_all.");
  }
  const scope = staffId ?? (canSeeAll ? null : actor.account.id);
  const filter: Filter<EvaluationDoc> = { archivedAt: null };
  if (scope) filter.staffId = scope;
  const rows = await findMany<EvaluationDoc>("evaluations", filter, {
    sort: { createdAt: -1 },
  });
  return json(req, { evaluations: rows.map(evaluationDto) });
});

/**
 * `POST /evaluations` — the three contract actions, each returning
 * `{evaluation: Evaluation}`:
 *   {action:"assign",      staffId, evaluatorId, period, dueAt}
 *   {action:"complete",    evaluationId, scores, strengths, improvements, feedback}
 *   {action:"acknowledge", evaluationId}
 *
 * Evaluations NEVER change a member's standing: `standing` on the entity is a
 * snapshot of the subject's standing at completion, and acknowledgement is the
 * subject's own receipt — neither writes to the staff account.
 */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const body = await readJson(req);
  // The only operation available to non-evaluators is self acknowledgement.
  requirePermission(actor, body.action === "acknowledge" ? "view:evaluations" : "create:evaluations");
  const action = str(body, "action", { required: true })!;

  if (action === "assign") return assignEvaluation(req, actor, body);
  if (action === "complete") return completeEvaluation(req, actor, body);
  if (action === "acknowledge") return acknowledgeEvaluation(req, actor, body);
  throw new ApiError("bad_request", "`action` must be one of: assign, complete, acknowledge.");
});

async function assignEvaluation(req: Request, actor: Actor, body: Record<string, unknown>) {
  requirePermission(actor, "create:evaluations");
  const staffId = str(body, "staffId", { required: true })!;
  await assertCanActOnStaff(actor, staffId);
  const evaluatorId = str(body, "evaluatorId", { required: true })!;
  const period = str(body, "period", { required: true, max: 80 })!;

  const evaluator = await findOne<StaffAccountDoc>("staffAccounts", { _id: evaluatorId, archivedAt: null });
  if (!evaluator) throw new ApiError("not_found", "Evaluator not found.");

  const now = new Date();
  const dueAt = optionalDay(body.dueAt, "dueAt");
  const row = await insertDoc<EvaluationDoc>("evaluations", {
    _id: newId("eval"),
    staffId,
    evaluatorId,
    period,
    status: "scheduled",
    dueAt,
    evaluationDate: null,
    scores: { moderation: null, communication: null, teamwork: null, activity: null, judgment: null },
    overallScore: null,
    standing: null,
    strengths: [],
    improvements: [],
    notes: "",
    nextEvaluationDate: dueAt,
    acknowledged: false,
    acknowledgedAt: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });

  await notifyStaff({
    staffId,
    actorId: actor.realAccount.id,
    kind: "evaluation",
    title: "An evaluation was scheduled for you",
    body: period ? `Period: ${period}` : "",
  });
  await audit({ req, actor, action: "evaluations.assigned", severity: "moderate", entityId: row.id, metadata: { staffId, evaluatorId } });
  return json(req, { evaluation: evaluationDto(row) }, 201);
}

async function completeEvaluation(req: Request, actor: Actor, body: Record<string, unknown>) {
  requirePermission(actor, "create:evaluations");
  const evaluationId = str(body, "evaluationId", { required: true })!;
  const row = await findOne<EvaluationDoc>("evaluations", { _id: evaluationId, archivedAt: null });
  if (!row) throw new ApiError("not_found", "Evaluation not found.");
  if (row.status === "completed") {
    throw new ApiError("conflict", "This evaluation is already completed.");
  }

  // Only the assigned evaluator (or a manager) may complete an evaluation,
  // and the subject must still be below the actor's rank.
  if (row.evaluatorId !== actor.account.id) {
    requirePermission(actor, "manage:evaluations");
  }
  await assertCanActOnStaff(actor, row.staffId);

  const scores = parseScores(body.scores);
  const strengths = stringArray(body.strengths, "strengths");
  const improvements = stringArray(body.improvements, "improvements");
  // The frontend transmits the notes text as `feedback` (frontendcontract §5).
  const feedback = str(body, "feedback", { max: 5000 }) ?? "";

  const now = new Date();
  const subject = await findOne<StaffAccountDoc>(
    "staffAccounts",
    { _id: row.staffId },
  );
  if (!subject) throw new ApiError("not_found", "Staff account not found.");

  // Completion rolls the member's review schedule forward (real persisted
  // schedule data) — it does not touch their standing.
  const schedule = await findOne<EvaluationScheduleDoc>("evaluationSchedules", { staffId: row.staffId, archivedAt: null });
  const nextEvaluationDate = schedule ? utcDay(new Date(now.getTime() + schedule.cadenceDays * 86400000)) : null;
  const updated = await withTransaction(async session => {
    const completed = await findOneAndUpdateGet<EvaluationDoc>("evaluations", { _id: row.id, status: row.status, archivedAt: null }, {
    status: "completed",
    scores,
    overallScore: overallScoreOf(scores),
    // Snapshot of the subject's standing at completion. Informational only:
    // completion never writes standing anywhere.
    standing: normalizeStanding(subject.standing),
    strengths,
    improvements,
    notes: feedback,
    completedAt: now,
    evaluationDate: utcDay(now),
    nextEvaluationDate,
    updatedAt: now,
    updatedBy: actor.realAccount.id,
    }, session);
    if (!completed) throw new ApiError("conflict", "Evaluation changed during completion.");
    if (schedule) await updateById("evaluationSchedules", schedule.id, {
      lastCompletedAt: now, nextDueAt: nextEvaluationDate, updatedAt: now, updatedBy: actor.realAccount.id,
    }, session);
    return completed;
  });

  await recordActivity({
    staffId: row.staffId,
    kind: "evaluation",
    message: "Evaluation completed",
    actorId: actor.realAccount.id,
  });
  await notifyStaff({
    staffId: row.staffId,
    actorId: actor.realAccount.id,
    kind: "evaluation",
    title: "An evaluation was completed for you",
    href: null,
  });
  await audit({ req, actor, action: "evaluations.completed", severity: "moderate", entityId: row.id, metadata: { staffId: row.staffId } });
  return json(req, { evaluation: evaluationDto(updated) });
}

async function acknowledgeEvaluation(req: Request, actor: Actor, body: Record<string, unknown>) {
  const evaluationId = str(body, "evaluationId", { required: true })!;
  const row = await findOne<EvaluationDoc>("evaluations", { _id: evaluationId, archivedAt: null });
  if (!row) throw new ApiError("not_found", "Evaluation not found.");

  // Acknowledgement is the SUBJECT's receipt of their evaluation. Nobody can
  // acknowledge on someone else's behalf, and it never mutates the account.
  if (row.staffId !== actor.account.id) {
    throw new ApiError("forbidden", "Only the evaluated staff member can acknowledge an evaluation.");
  }

  const now = new Date();
  const updated = await updateById<EvaluationDoc>("evaluations", row.id, {
    acknowledged: true,
    acknowledgedAt: row.acknowledgedAt ?? now,
    updatedAt: now,
    updatedBy: actor.realAccount.id,
  });
  if (!updated) throw new ApiError("not_found", "Evaluation not found.");

  await audit({ req, actor, action: "evaluations.acknowledged", severity: "low", entityId: row.id });
  return json(req, { evaluation: evaluationDto(updated) });
}

function stringArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 50) {
    throw new ApiError("bad_request", `\`${field}\` must be an array of at most 50 strings.`);
  }
  return value.map((item) => {
    if (typeof item !== "string") throw new ApiError("bad_request", `\`${field}\` entries must be strings.`);
    return item.slice(0, 500);
  });
}

function normalizeStanding(value: string): string | null {
  return [
    "outstanding",
    "good",
    "satisfactory",
    "needs_improvement",
    "probation",
    "unsatisfactory",
  ].includes(value)
    ? value
    : null;
}
