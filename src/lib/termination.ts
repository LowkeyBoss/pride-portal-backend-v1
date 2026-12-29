import {
  findOneAndUpdateGet, insertDoc, updateManyDocs, withTransaction,
  type StaffAccountDoc, type StaffHistoryDoc, type StaffSessionDoc,
} from "@/db";
import { type Actor, requirePermission } from "./auth";
import { ApiError, json, newId, nullableStr } from "./http";
import { canActOn, isRank, TERMINATION } from "./permissions";
import { getStaffOrThrow, recordActivity, writeAudit } from "./services";

/** Both account-status and staff-administration requests end here. Never accept
 * an actor, a timestamp, or a target rank from the request. There is only one
 * active Owner (active_owner_uq), so an Owner is never an eligible target. */
export async function terminate(req: Request, actor: Actor, staffId: string, body: Record<string, unknown>) {
  requirePermission(actor, "manage:staff");
  requirePermission(actor, TERMINATION);
  const issuer = actor.realAccount;
  if (actor.impersonating || actor.invalidImpersonation || actor.rank !== issuer.rank ||
      (actor.rank !== "owner" && actor.rank !== "admin")) {
    throw new ApiError("forbidden", "Termination is not allowed in this session.");
  }
  const target = await getStaffOrThrow(staffId);
  if (issuer.id === staffId || !isRank(target.rank) || !canActOn(actor.rank, target.rank) || target.archivedAt) {
    throw new ApiError("forbidden", "This account is protected.");
  }
  if (target.status === "terminated") throw new ApiError("conflict", "Account already terminated.");
  const reason = nullableStr(body, "reason", 1000) ?? nullableStr(body, "note", 1000) ?? nullableStr(body, "reference", 1000);
  if (!reason?.trim()) throw new ApiError("bad_request", "A termination reason or administrative reference is required.");
  const now = new Date();
  await withTransaction(async session => {
    const row = await findOneAndUpdateGet<StaffAccountDoc>("staffAccounts", {
      _id: staffId, rank: target.rank, archivedAt: null, status: target.status, tokenVersion: target.tokenVersion,
    }, {
      status: "terminated", terminatedAt: now, statusSince: now, statusReason: reason,
      staffStatus: "inactive", staffStatusSince: now, tokenVersion: target.tokenVersion + 1,
      updatedAt: now, updatedBy: issuer.id,
    }, session);
    if (!row) throw new ApiError("conflict", "Staff account changed. Refresh and try again.");
    await updateManyDocs<StaffSessionDoc>("staffSessions", { staffId, revokedAt: null }, { revokedAt: now }, session);
    await insertDoc<StaffHistoryDoc>("staffHistory", {
      _id: newId("hist"), staffId, kind: "status", fromValue: target.status, toValue: "terminated",
      reason: null, occurredAt: now, archivedAt: null, createdAt: now, createdBy: issuer.id, updatedBy: null,
    }, session);
    await writeAudit({ req, actor, action: "staff.remove", severity: "critical", entityType: "staff", entityId: staffId,
      metadata: { reason, targetRank: target.rank, terminatedAt: now, status: "terminated" } }, session);
  });
  await recordActivity({ staffId, kind: "staff_remove", message: "Staff account terminated", actorId: issuer.id, visibility: "private" });
  return json(req, { ok: true });
}
