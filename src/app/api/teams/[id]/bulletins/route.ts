import { findById, findMany, insertDoc, type TeamBulletinDoc, type TeamDoc } from "@/db";
import { ApiError, boolValue, json, newId, readJson, str } from "@/lib/http";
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
  const rows = await findMany<TeamBulletinDoc>(
    "teamBulletins",
    { teamId: id, archivedAt: null },
    { sort: { pinned: -1, createdAt: -1 } },
  );
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:team_bulletins");
  const { id } = await ctx.params;
  const body = await readJson(req);
  const team = await findById<TeamDoc>("teams", id);
  if (!team || team.archivedAt) throw new ApiError("not_found", "Team not found.");
  const now = new Date();
  const row = await insertDoc<TeamBulletinDoc>("teamBulletins", {
    _id: newId("bul"),
    teamId: id,
    title: str(body, "title", { required: true, max: 160 })!,
    body: str(body, "body", { max: 10000 }) ?? "",
    pinned: boolValue(body, "pinned") ?? false,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "teams.bulletin_created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});
