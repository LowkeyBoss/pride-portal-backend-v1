import {
  findMany,
  updateOneGet,
  type TrainingAssignmentDoc,
  type TrainingModuleDoc,
} from "@/db";
import { ApiError, enumValue, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Training overview for a staff member, including progress. */
export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:training");
  const requested = new URL(req.url).searchParams.get("staffId") ?? actor.account.id;
  if (requested !== actor.account.id) requirePermission(actor, "view:training_all");

  const assignments = await findMany<TrainingAssignmentDoc>("trainingAssignments", {
    staffId: requested,
  });
  const moduleIds = [...new Set(assignments.map((a) => a.moduleId))];
  const modules = moduleIds.length
    ? await findMany<TrainingModuleDoc>("trainingModules", {
        _id: { $in: moduleIds },
        archivedAt: null,
      })
    : [];
  const moduleById = new Map(modules.map((m) => [m.id, m]));
  const rows = assignments
    .filter((a) => moduleById.has(a.moduleId))
    .map((a) => ({ ...a, module: moduleById.get(a.moduleId)! }));

  const requiredRows = rows.filter((r) => r.module.required);
  const completedRequired = requiredRows.filter((r) => r.status === "completed").length;

  return json(req, {
    staffId: requested,
    items: rows,
    progress: {
      requiredAssigned: requiredRows.length,
      requiredCompleted: completedRequired,
      percent: requiredRows.length ? Math.round((completedRequired / requiredRows.length) * 100) : 0,
    },
    nextCursor: null,
  });
});

/** Update the current user's (or a managed user's) progress on a module. */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const body = await readJson(req);
  const moduleId = str(body, "moduleId", { required: true })!;
  const staffId = str(body, "staffId") ?? actor.account.id;
  const status = enumValue(body, "status", ["assigned", "in_progress", "completed"] as const, true)!;

  if (staffId === actor.account.id) requirePermission(actor, "complete:training");
  else requirePermission(actor, "manage:training");

  const row = await updateOneGet<TrainingAssignmentDoc>(
    "trainingAssignments",
    { staffId, moduleId },
    {
      status,
      completedAt: status === "completed" ? new Date() : null,
      updatedAt: new Date(),
      updatedBy: actor.realAccount.id,
    },
  );
  if (!row) throw new ApiError("not_found", "Training assignment not found.");

  if (status === "completed") {
    await recordActivity({
      staffId,
      kind: "training",
      message: "Completed a training module",
      href: `/training/${moduleId}`,
      actorId: actor.realAccount.id,
    });
  }
  await audit({ req, actor, action: "training.progress", severity: "low", entityId: row.id, metadata: { status } });
  return json(req, row);
});
