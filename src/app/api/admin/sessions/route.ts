import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { staffAccounts, staffSessions } from "@/db/schema";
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
  const rows = await db
    .select({ session: staffSessions, staff: staffAccounts })
    .from(staffSessions)
    .innerJoin(staffAccounts, eq(staffAccounts.id, staffSessions.staffId))
    .where(and(isNull(staffSessions.revokedAt), staffId ? eq(staffSessions.staffId, staffId) : sql`true`))
    .orderBy(desc(staffSessions.lastSeenAt))
    .limit(200);
  return json(req, {
    items: rows.map((r) => ({
      ...r.session,
      ip: showIp ? r.session.ip : null,
      staff: publicStaff(r.staff),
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

  await db.transaction(async (tx) => {
    await tx
      .update(staffSessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(staffSessions.staffId, staffId), isNull(staffSessions.revokedAt)));
    await tx
      .update(staffAccounts)
      .set({ tokenVersion: target.tokenVersion + 1, updatedBy: actor.realAccount.id })
      .where(eq(staffAccounts.id, staffId));
  });

  await audit({ req, actor, action: "admin.sessions_revoked", severity: "critical", entityType: "staff", entityId: staffId });
  return json(req, { ok: true });
});
