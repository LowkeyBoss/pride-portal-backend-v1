import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { staffAccounts, staffHistory, staffSessions } from "@/db/schema";
import { ApiError, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, publicStaff, requireActor, requirePermission } from "@/lib/auth";
import { assignableRanks, canActOn, isRank, RANKS, RANK_ORDER, type Rank } from "@/lib/permissions";
import { audit, getStaffOrThrow, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STANDINGS = ["good", "monitoring", "probation", "final"] as const;
const STATUSES = ["active", "suspended", "terminated", "disabled"] as const;

/**
 * Administrative staff mutations: rank change, standing change, status change,
 * and termination. All changes are transactional and history-logged.
 */
export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:staff");

  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true })!;
  const rank = enumValue(body, "rank", RANKS) as Rank | undefined;
  const standing = enumValue(body, "standing", STANDINGS);
  const status = enumValue(body, "status", STATUSES);
  const reason = str(body, "reason", { max: 1000 });

  const target = await getStaffOrThrow(staffId);
  const targetRank = isRank(target.rank) ? target.rank : "junior_mod";
  if (target.id === actor.realAccount.id) {
    throw new ApiError("forbidden", "You cannot administer your own account.");
  }
  if (!canActOn(actor.rank, targetRank)) {
    throw new ApiError("forbidden", "Target is at or above your rank.");
  }
  if (!rank && !standing && !status) throw new ApiError("bad_request", "Nothing to change.");
  if ((standing || status) && !reason) {
    throw new ApiError("bad_request", "`reason` is required for standing or status changes.");
  }
  if (rank) {
    requirePermission(actor, "manage:staff_rank");
    if (!assignableRanks(actor.rank).includes(rank)) {
      throw new ApiError("forbidden", "That rank exceeds your assignable ceiling.");
    }
  }
  if (standing) requirePermission(actor, "manage:staff_standing");
  if (status) requirePermission(actor, "manage:staff_status");
  if (status === "terminated") requirePermission(actor, "manage:staff_termination");

  const now = new Date();
  const revokeSessions = Boolean(status && status !== "active");

  const updated = await db.transaction(async (tx) => {
    const patch: Record<string, unknown> = { updatedAt: now, updatedBy: actor.realAccount.id };
    if (rank) patch.rank = rank;
    if (standing) {
      patch.standing = standing;
      patch.standingReason = reason ?? null;
    }
    if (status) {
      patch.status = status;
      patch.statusSince = now;
    }
    if (revokeSessions) patch.tokenVersion = target.tokenVersion + 1;

    const [row] = await tx
      .update(staffAccounts)
      .set(patch)
      .where(eq(staffAccounts.id, staffId))
      .returning();

    const history: (typeof staffHistory.$inferInsert)[] = [];
    if (rank) {
      history.push({
        id: newId("hist"),
        staffId,
        kind: RANK_ORDER[rank] > RANK_ORDER[targetRank] ? "promotion" : "demotion",
        fromValue: targetRank,
        toValue: rank,
        reason: reason ?? null,
        createdBy: actor.realAccount.id,
      });
    }
    if (standing) {
      history.push({
        id: newId("hist"),
        staffId,
        kind: "standing",
        fromValue: target.standing,
        toValue: standing,
        reason: reason ?? null,
        createdBy: actor.realAccount.id,
      });
    }
    if (status) {
      history.push({
        id: newId("hist"),
        staffId,
        kind: "status",
        fromValue: target.status,
        toValue: status,
        reason: reason ?? null,
        createdBy: actor.realAccount.id,
      });
    }
    if (history.length) await tx.insert(staffHistory).values(history);

    if (revokeSessions) {
      await tx
        .update(staffSessions)
        .set({ revokedAt: now })
        .where(and(eq(staffSessions.staffId, staffId), isNull(staffSessions.revokedAt)));
    }
    return row;
  });

  if (rank) {
    await recordActivity({
      staffId,
      kind: "rank_change",
      message: `Rank changed from ${targetRank} to ${rank}`,
      actorId: actor.realAccount.id,
    });
  }
  if (status) {
    await recordActivity({
      staffId,
      kind: "status_change",
      message: `Status changed to ${status}`,
      actorId: actor.realAccount.id,
    });
  }
  await audit({
    req,
    actor,
    action: "staff.administration",
    severity: "critical",
    entityType: "staff",
    entityId: staffId,
    metadata: { rank, standing, status, reason },
  });

  return json(req, publicStaff(updated, { includePrivate: true, includeContact: true }));
});
