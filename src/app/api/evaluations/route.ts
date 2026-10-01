import {
  findMany,
  findOne,
  insertDoc,
  updateById,
  type EvaluationDoc,
  type EvaluationScheduleDoc,
} from "@/db";
import type { Filter } from "mongodb";
import { ApiError, enumValue, intValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertCanActOnStaff, audit, notifyStaff, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:evaluations");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true })!;
  await assertCanActOnStaff(actor, staffId);
  const status = enumValue(body, "status", ["draft", "completed"] as const) ?? "draft";
  const scoresRaw = (body.scores && typeof body.scores === "object" ? body.scores : {}) as Record<
    string,
    unknown
  >;
  // Scores must be a flat string->number map; anything else is rejected so
  // hostile payloads cannot smuggle operators into stored documents.
  const scores: Record<string, number> = {};
  const entries = Object.entries(scoresRaw);
  if (entries.length > 50) throw new ApiError("bad_request", "`scores` has too many entries (max 50).");
  for (const [k, v] of entries) {
    // Keys become stored field names: no operators (`$…`), no dotted paths.
    if (!k || k.length > 60 || k.startsWith("$") || k.includes(".") || k.includes("\0")) {
      throw new ApiError("bad_request", "`scores` contains an invalid key.");
    }
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new ApiError("bad_request", `\`scores.${k}\` must be a number.`);
    }
    scores[k] = v;
  }

  const now = new Date();
  const row = await insertDoc<EvaluationDoc>("evaluations", {
    _id: newId("eval"),
    staffId,
    templateId: str(body, "templateId") ?? null,
    period: str(body, "period", { max: 40 }) ?? null,
    status,
    score: intValue(body, "score") ?? null,
    scores,
    summary: str(body, "summary", { max: 5000 }) ?? "",
    completedAt: status === "completed" ? now : null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });

  if (status === "completed") {
    // Evaluation completion never changes staff standing automatically.
    const schedule = await findOne<EvaluationScheduleDoc>("evaluationSchedules", { staffId });
    if (schedule) {
      await updateById("evaluationSchedules", schedule.id, {
        lastCompletedAt: now,
        nextDueAt: new Date(now.getTime() + schedule.cadenceDays * 86400000),
        updatedAt: now,
        updatedBy: actor.realAccount.id,
      });
    }
    await recordActivity({
      staffId,
      kind: "evaluation",
      message: "Evaluation completed",
      actorId: actor.realAccount.id,
    });
    await notifyStaff({
      staffId,
      actorId: actor.realAccount.id,
      kind: "evaluation",
      title: "An evaluation was completed for you",
    });
  }

  await audit({ req, actor, action: "evaluations.created", severity: "moderate", entityId: row.id });
  return json(req, row, 201);
});
