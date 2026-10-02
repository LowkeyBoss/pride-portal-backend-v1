import {
  findMany,
  findOne,
  insertDoc,
  updateOneGet,
  type TrainingModuleDoc,
  type TrainingProgressDoc,
} from "@/db";
import type { Filter } from "mongodb";
import { ApiError, intValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit, recordActivity } from "@/lib/services";
import { progressDto } from "@/lib/training-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `GET /training` → `{progress: [TrainingProgressRecord]}` (frontendcontract
 * §5). Only rows that were actually created by an assignment, start, or
 * completion exist — progress is never manufactured.
 */
export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:training");
  const requested = new URL(req.url).searchParams.get("staffId") ?? actor.account.id;
  if (requested !== actor.account.id) requirePermission(actor, "view:training_all");

  const filter: Filter<TrainingProgressDoc> = { staffId: requested };
  const rows = await findMany<TrainingProgressDoc>("trainingProgress", filter, {
    sort: { updatedAt: -1 },
  });
  return json(req, { progress: rows.map(progressDto) });
});

/**
 * `POST /training` — the two contract actions, operating on the SESSION user
 * (the acting staff id is never sent by the frontend):
 *   {action:"start", moduleId}            → `{progress: TrainingProgressRecord}`
 *   {action:"complete", moduleId, score}  → `{progress: TrainingProgressRecord}`
 */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "complete:training");
  const body = await readJson(req);
  const action = str(body, "action", { required: true })!;
  if (action !== "start" && action !== "complete") {
    throw new ApiError("bad_request", "`action` must be \"start\" or \"complete\".");
  }
  const moduleId = str(body, "moduleId", { required: true })!;

  const moduleDoc = await findOne<TrainingModuleDoc>("trainingModules", {
    _id: moduleId,
    archivedAt: null,
  });
  if (!moduleDoc || moduleDoc.status !== "published") {
    throw new ApiError("not_found", "Training module not found.");
  }

  const staffId = actor.account.id;
  const existing = await findOne<TrainingProgressDoc>("trainingProgress", { staffId, moduleId });
  const now = new Date();

  if (action === "start") {
    if (existing?.status === "completed") {
      throw new ApiError("conflict", "This module is already completed.");
    }
    const row = existing
      ? await updateOneGet<TrainingProgressDoc>(
          "trainingProgress",
          { staffId, moduleId },
          {
            status: "in_progress",
            ...(existing.startedAt ? {} : { startedAt: now }),
            updatedAt: now,
          },
        )
      : await insertDoc<TrainingProgressDoc>("trainingProgress", {
          _id: newId("tprg"),
          staffId,
          moduleId,
          status: "in_progress",
          score: null,
          startedAt: now,
          completedAt: null,
          assignedBy: null,
          dueDate: null,
          createdAt: now,
          updatedAt: now,
        });
    if (!row) throw new ApiError("not_found", "Training progress not found.");
    await audit({ req, actor, action: "training.started", severity: "low", entityId: row.id, metadata: { moduleId } });
    return json(req, { progress: progressDto(row) });
  }

  // action === "complete"
  if (existing?.status === "completed") {
    throw new ApiError("conflict", "This module is already completed.");
  }
  const rawScore = body.score;
  let score: number | null = null;
  if (rawScore !== undefined && rawScore !== null) {
    const parsed = intValue(body, "score");
    if (parsed === undefined || parsed < 0 || parsed > 100) {
      throw new ApiError("bad_request", "`score` must be a number between 0 and 100, or null.");
    }
    score = parsed;
  }
  const row = existing
    ? await updateOneGet<TrainingProgressDoc>(
        "trainingProgress",
        { staffId, moduleId },
        { status: "completed", completedAt: now, score, updatedAt: now },
      )
    : await insertDoc<TrainingProgressDoc>("trainingProgress", {
        _id: newId("tprg"),
        staffId,
        moduleId,
        status: "completed",
        score,
        startedAt: null,
        completedAt: now,
        assignedBy: null,
        dueDate: null,
        createdAt: now,
        updatedAt: now,
      });
  if (!row) throw new ApiError("not_found", "Training progress not found.");

  await recordActivity({
    staffId,
    kind: "training",
    message: "Completed a training module",
    href: `/training/${moduleId}`,
    actorId: actor.realAccount.id,
  });
  await audit({ req, actor, action: "training.completed", severity: "low", entityId: row.id, metadata: { moduleId, score } });
  return json(req, { progress: progressDto(row) });
});
