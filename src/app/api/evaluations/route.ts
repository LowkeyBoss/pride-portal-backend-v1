import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { evaluations, evaluationSchedules } from "@/db/schema";
import { enumValue, intValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:evaluations");
  const staffId = new URL(req.url).searchParams.get("staffId");
  const canSeeAll = actor.permissions.has("view:evaluations_all");
  const scope = staffId ?? (canSeeAll ? null : actor.account.id);
  const rows = await db
    .select()
    .from(evaluations)
    .where(
      and(
        isNull(evaluations.archivedAt),
        scope ? eq(evaluations.staffId, scope) : sql`true`,
        canSeeAll || !scope || scope === actor.account.id ? sql`true` : sql`false`,
      ),
    )
    .orderBy(desc(evaluations.createdAt));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:evaluations");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true })!;
  const status = enumValue(body, "status", ["draft", "completed"] as const) ?? "draft";
  const scores = (body.scores && typeof body.scores === "object" ? body.scores : {}) as Record<string, number>;

  const [row] = await db
    .insert(evaluations)
    .values({
      id: newId("eval"),
      staffId,
      templateId: str(body, "templateId") ?? null,
      period: str(body, "period", { max: 40 }) ?? null,
      status,
      score: intValue(body, "score") ?? null,
      scores,
      summary: str(body, "summary", { max: 5000 }) ?? "",
      completedAt: status === "completed" ? new Date() : null,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();

  if (status === "completed") {
    // Evaluation completion never changes staff standing automatically.
    const [schedule] = await db
      .select()
      .from(evaluationSchedules)
      .where(eq(evaluationSchedules.staffId, staffId));
    if (schedule) {
      await db
        .update(evaluationSchedules)
        .set({
          lastCompletedAt: new Date(),
          nextDueAt: new Date(Date.now() + schedule.cadenceDays * 86400000),
          updatedAt: new Date(),
          updatedBy: actor.realAccount.id,
        })
        .where(eq(evaluationSchedules.id, schedule.id));
    }
    await recordActivity({
      staffId,
      kind: "evaluation",
      message: "Evaluation completed",
      actorId: actor.realAccount.id,
    });
  }

  await audit({ req, actor, action: "evaluations.created", severity: "moderate", entityId: row.id });
  return json(req, row, 201);
});
