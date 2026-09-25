import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { commendations } from "@/db/schema";
import { ApiError, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:commendations");
  const staffId = new URL(req.url).searchParams.get("staffId");
  const rows = await db
    .select()
    .from(commendations)
    .where(and(isNull(commendations.archivedAt), staffId ? eq(commendations.staffId, staffId) : sql`true`))
    .orderBy(desc(commendations.createdAt));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:commendations");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true })!;
  if (staffId === actor.account.id) throw new ApiError("forbidden", "You cannot commend yourself.");
  const [row] = await db
    .insert(commendations)
    .values({
      id: newId("comm"),
      staffId,
      teamId: str(body, "teamId") ?? null,
      message: str(body, "message", { required: true, max: 2000 })!,
      createdBy: actor.realAccount.id,
    })
    .returning();
  await recordActivity({
    staffId,
    kind: "commendation",
    message: "Received a commendation",
    actorId: actor.realAccount.id,
  });
  await audit({ req, actor, action: "commendations.created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});
