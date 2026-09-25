import { and, asc, eq, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { evaluationSchedules } from "@/db/schema";
import { ApiError, dateValue, intValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:evaluation_schedules");
  const due = new URL(req.url).searchParams.get("due") === "true";
  const rows = await db
    .select()
    .from(evaluationSchedules)
    .where(
      and(
        isNull(evaluationSchedules.archivedAt),
        due ? lte(evaluationSchedules.nextDueAt, new Date()) : sql`true`,
      ),
    )
    .orderBy(asc(evaluationSchedules.nextDueAt));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:evaluation_schedules");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true })!;
  const cadenceDays = intValue(body, "cadenceDays") ?? 90;
  if (cadenceDays < 7 || cadenceDays > 365) throw new ApiError("bad_request", "`cadenceDays` must be 7-365.");
  const nextDueAt = dateValue(body, "nextDueAt") ?? new Date(Date.now() + cadenceDays * 86400000);

  const [row] = await db
    .insert(evaluationSchedules)
    .values({
      id: newId("esch"),
      staffId,
      cadenceDays,
      nextDueAt,
      assigneeId: str(body, "assigneeId") ?? null,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .onConflictDoUpdate({
      target: evaluationSchedules.staffId,
      set: { cadenceDays, nextDueAt, updatedAt: new Date(), updatedBy: actor.realAccount.id, archivedAt: null },
    })
    .returning();
  await audit({ req, actor, action: "evaluation_schedules.upserted", severity: "moderate", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:evaluation_schedules");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const cadenceDays = intValue(body, "cadenceDays");
  const nextDueAt = dateValue(body, "nextDueAt");
  const [row] = await db
    .update(evaluationSchedules)
    .set({
      ...(cadenceDays ? { cadenceDays } : {}),
      ...(nextDueAt ? { nextDueAt } : {}),
      ...(str(body, "assigneeId") ? { assigneeId: str(body, "assigneeId")! } : {}),
      updatedAt: new Date(),
      updatedBy: actor.realAccount.id,
    })
    .where(eq(evaluationSchedules.id, id))
    .returning();
  if (!row) throw new ApiError("not_found", "Schedule not found.");
  await audit({ req, actor, action: "evaluation_schedules.updated", severity: "low", entityId: id });
  return json(req, row);
});
