import {
  deleteOneDoc,
  findById,
  findMany,
  upsertGet,
  type StaffAccountDoc,
  type TeamDoc,
  type TeamMemberDoc,
} from "@/db";
import { ApiError, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, publicStaff, requireActor, requirePermission } from "@/lib/auth";
import { assertStaffExists, audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:teams");
  const { id } = await ctx.params;
  const members = await findMany<TeamMemberDoc>("teamMembers", { teamId: id });
  const staffIds = [...new Set(members.map((m) => m.staffId))];
  const staffRows = staffIds.length
    ? await findMany<StaffAccountDoc>("staffAccounts", { _id: { $in: staffIds } })
    : [];
  const staffById = new Map(staffRows.map((s) => [s.id, s]));
  return json(req, {
    items: members
      .filter((m) => staffById.has(m.staffId))
      .map((m) => ({ ...m, staff: publicStaff(staffById.get(m.staffId)!) })),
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
  const team = await findById<TeamDoc>("teams", id);
  if (!team || team.archivedAt) throw new ApiError("not_found", "Team not found.");
  await assertStaffExists(staffId);
  const row = await upsertGet<TeamMemberDoc>(
    "teamMembers",
    { teamId: id, staffId },
    { role },
    {
      _id: `${id}::${staffId}`,
      teamId: id,
      staffId,
      createdAt: new Date(),
      createdBy: actor.realAccount.id,
    },
  );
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
  await deleteOneDoc<TeamMemberDoc>("teamMembers", { teamId: id, staffId });
  await audit({ req, actor, action: "teams.member_removed", severity: "moderate", entityId: id, metadata: { staffId } });
  return json(req, { ok: true });
});
