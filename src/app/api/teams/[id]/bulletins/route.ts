import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { teamBulletins } from "@/db/schema";
import { boolValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:team_bulletins");
  const { id } = await ctx.params;
  const rows = await db
    .select()
    .from(teamBulletins)
    .where(and(eq(teamBulletins.teamId, id), isNull(teamBulletins.archivedAt)))
    .orderBy(desc(teamBulletins.pinned), desc(teamBulletins.createdAt));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:team_bulletins");
  const { id } = await ctx.params;
  const body = await readJson(req);
  const [row] = await db
    .insert(teamBulletins)
    .values({
      id: newId("bul"),
      teamId: id,
      title: str(body, "title", { required: true, max: 160 })!,
      body: str(body, "body", { max: 10000 }) ?? "",
      pinned: boolValue(body, "pinned") ?? false,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();
  await audit({ req, actor, action: "teams.bulletin_created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});
