import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { trainingAssignments } from "@/db/schema";
import { dateValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:training");
  const staffId = new URL(req.url).searchParams.get("staffId");
  if (staffId && staffId !== actor.account.id) requirePermission(actor, "view:training_all");
  const scope = staffId ?? (actor.permissions.has("view:training_all") ? null : actor.account.id);
  const rows = await db
    .select()
    .from(trainingAssignments)
    .where(scope ? eq(trainingAssignments.staffId, scope) : sql`true`)
    .orderBy(desc(trainingAssignments.createdAt));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "assign:training");
  const body = await readJson(req);
  const staffIds = Array.isArray(body.staffIds)
    ? (body.staffIds as string[])
    : [str(body, "staffId", { required: true })!];
  const moduleIds = Array.isArray(body.moduleIds)
    ? (body.moduleIds as string[])
    : [str(body, "moduleId", { required: true })!];
  const dueAt = dateValue(body, "dueAt") ?? null;

  const values = staffIds.flatMap((staffId) =>
    moduleIds.map((moduleId) => ({
      id: newId("tasg"),
      staffId,
      moduleId,
      dueAt,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })),
  );

  const inserted = await db
    .insert(trainingAssignments)
    .values(values)
    .onConflictDoUpdate({
      target: [trainingAssignments.staffId, trainingAssignments.moduleId],
      set: { dueAt, updatedAt: new Date(), updatedBy: actor.realAccount.id },
    })
    .returning();

  for (const staffId of staffIds) {
    await recordActivity({
      staffId,
      kind: "training_assigned",
      message: `${moduleIds.length} training module(s) assigned`,
      actorId: actor.realAccount.id,
    });
  }
  await audit({ req, actor, action: "training.assigned", severity: "moderate", metadata: { staffIds, moduleIds } });
  return json(req, { items: inserted }, 201);
});


