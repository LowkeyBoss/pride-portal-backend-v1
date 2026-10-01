import {
  collection,
  findMany,
  type TrainingAssignmentDoc,
  type TrainingModuleDoc,
} from "@/db";
import { ApiError, dateValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertStaffExists, audit, notifyStaff, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:training");
  const staffId = new URL(req.url).searchParams.get("staffId");
  if (staffId && staffId !== actor.account.id) requirePermission(actor, "view:training_all");
  const scope = staffId ?? (actor.permissions.has("view:training_all") ? null : actor.account.id);
  const rows = await findMany<TrainingAssignmentDoc>(
    "trainingAssignments",
    scope ? { staffId: scope } : {},
    { sort: { createdAt: -1 } },
  );
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "assign:training");
  const body = await readJson(req);
  const staffIds = Array.isArray(body.staffIds)
    ? (body.staffIds as unknown[]).map((v) => String(v))
    : [str(body, "staffId", { required: true })!];
  const moduleIds = Array.isArray(body.moduleIds)
    ? (body.moduleIds as unknown[]).map((v) => String(v))
    : [str(body, "moduleId", { required: true })!];
  if (!staffIds.length || !moduleIds.length) {
    throw new ApiError("bad_request", "At least one staff member and one module are required.");
  }
  if (staffIds.length * moduleIds.length > 500) {
    throw new ApiError("bad_request", "Too many assignments in one request (max 500).");
  }
  const dueAt = dateValue(body, "dueAt") ?? null;
  const now = new Date();

  // Every referenced staff member and (active) module must exist: assignments
  // for unknown ids would be orphaned data nobody can ever see or complete.
  await assertStaffExists(...staffIds);
  const uniqueModuleIds = [...new Set(moduleIds)];
  const modules = await findMany<TrainingModuleDoc>("trainingModules", {
    _id: { $in: uniqueModuleIds },
    archivedAt: null,
  });
  if (modules.length !== uniqueModuleIds.length) {
    throw new ApiError("not_found", "Training module not found.");
  }

  const col = await collection<TrainingAssignmentDoc>("trainingAssignments");
  await col.bulkWrite(
    staffIds.flatMap((staffId) =>
      moduleIds.map((moduleId) => ({
        updateOne: {
          filter: { staffId, moduleId },
          update: {
            $set: { dueAt, updatedAt: now, updatedBy: actor.realAccount.id },
            $setOnInsert: {
              _id: newId("tasg"),
              staffId,
              moduleId,
              status: "assigned",
              completedAt: null,
              createdAt: now,
              createdBy: actor.realAccount.id,
            },
          },
          upsert: true,
        },
      })),
    ),
  );
  const inserted = await findMany<TrainingAssignmentDoc>("trainingAssignments", {
    staffId: { $in: staffIds },
    moduleId: { $in: moduleIds },
  });

  for (const staffId of staffIds) {
    await recordActivity({
      staffId,
      kind: "training_assigned",
      message: `${moduleIds.length} training module(s) assigned`,
      actorId: actor.realAccount.id,
    });
    await notifyStaff({
      staffId,
      actorId: actor.realAccount.id,
      kind: "training_assigned",
      title: `${moduleIds.length} training module(s) assigned to you`,
      body: dueAt ? `Due ${dueAt.toISOString().slice(0, 10)}` : "",
    });
  }
  await audit({ req, actor, action: "training.assigned", severity: "moderate", metadata: { staffIds, moduleIds } });
  return json(req, { items: inserted }, 201);
});
