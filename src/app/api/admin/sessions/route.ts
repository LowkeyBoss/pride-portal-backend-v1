import {
  findById,
  findMany,
  updateById,
  updateManyDocs,
  withTransaction,
  type StaffAccountDoc,
  type StaffSessionDoc,
} from "@/db";
import type { ClientSession } from "mongodb";
import { ApiError, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, publicStaff, requireActor, requirePermission } from "@/lib/auth";
import { canActOn, isRank } from "@/lib/permissions";
import { audit, getStaffOrThrow } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:admin_sessions");
  const staffId = new URL(req.url).searchParams.get("staffId");
  const showIp = actor.permissions.has("view:ip_details");
  const rows = await findMany<StaffSessionDoc>(
    "staffSessions",
    { revokedAt: null, ...(staffId ? { staffId } : {}) },
    { sort: { lastSeenAt: -1 }, limit: 200 },
  );
  const staffIds = [...new Set(rows.map((r) => r.staffId))];
  const staffRows = await findMany<StaffAccountDoc>("staffAccounts", { _id: { $in: staffIds } });
  const staffById = new Map(staffRows.map((s) => [s.id, s]));
  return json(req, {
    items: rows
      .filter((r) => staffById.has(r.staffId))
      .map((r) => ({
        ...r,
        ip: showIp ? r.ip : null,
        staff: publicStaff(staffById.get(r.staffId)!),
      })),
    nextCursor: null,
  });
});

/** Revoke sessions for a staff member (optionally bumping their token version). */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:admin_sessions");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true })!;
  const target = await getStaffOrThrow(staffId);
  const targetRank = isRank(target.rank) ? target.rank : "junior_mod";
  if (target.id !== actor.realAccount.id && !canActOn(actor.rank, targetRank)) {
    throw new ApiError("forbidden", "Target is at or above your rank.");
  }

  await withTransaction(async (session: ClientSession | undefined) => {
    await updateManyDocs<StaffSessionDoc>(
      "staffSessions",
      { staffId, revokedAt: null },
      { revokedAt: new Date() },
      session,
    );
    await updateById(
      "staffAccounts",
      staffId,
      { tokenVersion: target.tokenVersion + 1, updatedBy: actor.realAccount.id },
      session,
    );
  });

  await audit({ req, actor, action: "admin.sessions_revoked", severity: "critical", entityType: "staff", entityId: staffId });
  return json(req, { ok: true });
});
