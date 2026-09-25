import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { staffAccounts, teamMembers } from "@/db/schema";
import { ApiError, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, publicStaff, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:teams");
  const { id } = await ctx.params;
  const rows = await db
    .select({ member: teamMembers, staff: staffAccounts })
    .from(teamMembers)
    .innerJoin(staffAccounts, eq(staffAccounts.id, teamMembers.staffId))
    .where(eq(teamMembers.teamId, id));
  return json(req, {
    items: rows.map((r) => ({ ...r.member, staff: publicStaff(r.staff) })),
    nextCursor: null,
  });
});

export const POST = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:team_members");
  const { id } = await ctx.params;
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true })!;
  const role = str(body, "role", { max: 40 }) ?? "member";
  const [row] = await db
    .insert(teamMembers)
    .values({ teamId: id, staffId, role, createdBy: actor.realAccount.id })
    .onConflictDoUpdate({ target: [teamMembers.teamId, teamMembers.staffId], set: { role } })
    .returning();
  await audit({ req, actor, action: "teams.member_added", severity: "moderate", entityId: id, metadata: { staffId, role } });
  return json(req, row, 201);
});

export const DELETE = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:team_members");
  const { id } = await ctx.params;
  const staffId = new URL(req.url).searchParams.get("staffId");
  if (!staffId) throw new ApiError("bad_request", "`staffId` is required.");
  await db
    .delete(teamMembers)
    .where(and(eq(teamMembers.teamId, id), eq(teamMembers.staffId, staffId)));
  await audit({ req, actor, action: "teams.member_removed", severity: "moderate", entityId: id, metadata: { staffId } });
  return json(req, { ok: true });
});
