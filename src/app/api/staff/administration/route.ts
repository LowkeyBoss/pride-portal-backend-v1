import {
  insertManyDocs,
  updateById,
  updateManyDocs,
  withTransaction,
  type StaffAccountDoc,
  type StaffHistoryDoc,
  type StaffSessionDoc,
} from "@/db";
import type { ClientSession } from "mongodb";
import { ApiError, enumValue, json, newId, nullableStr, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assignableRanks, canActOn, isRank, RANK_ORDER, type Rank } from "@/lib/permissions";
import { audit, getStaffOrThrow, notifyStaff, recordActivity } from "@/lib/services";
import { staffProfile } from "@/lib/staff-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STANDINGS = ["outstanding", "good", "satisfactory", "needs_improvement", "probation", "unsatisfactory"] as const;
const PROFILE_STATUSES = ["active", "away", "on_leave", "inactive"] as const;

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  // Authorization is decided before the body is parsed: a caller who cannot
  // administer staff at all must receive 403 regardless of what they sent
  // (every other mutation route in this API follows the same ordering).
  requirePermission(actor, "manage:staff");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true, max: 120 })!;
  const legacyRank = enumValue(body, "rank", ["junior_mod", "moderator", "senior_mod", "admin", "owner"] as const);
  const legacyStanding = enumValue(body, "standing", STANDINGS);
  const action = str(body, "action", { max: 30 }) ??
    (legacyRank ? "role" : legacyStanding ? "standing" : body.status === "terminated" ? "remove" : "leave");
  if (!(action === "role" || action === "standing" || action === "leave" || action === "remove")) {
    throw new ApiError("bad_request", "`action` must be role, standing, leave or remove.");
  }

  const target = await getStaffOrThrow(staffId);
  const targetRank = isRank(target.rank) ? target.rank : "junior_mod";
  if (target.id === actor.realAccount.id) throw new ApiError("forbidden", "You cannot administer your own account.");
  if (!canActOn(actor.rank, targetRank)) throw new ApiError("forbidden", "Target is at or above your rank.");

  const note = nullableStr(body, "note", 1000) ?? str(body, "reason", { max: 1000 }) ?? null;
  const now = new Date();
  let patch: Record<string, unknown> = {};
  let historyKind = "";
  let historyFrom: string | null = null;
  let historyTo: string | null = null;
  let activityMessage = "";
  let notification: { kind: string; title: string } | null = null;

  if (action === "role") {
    const role = (enumValue(body, "role", ["junior_mod", "moderator", "senior_mod", "admin", "owner"] as const) ?? legacyRank) as Rank | undefined;
    if (!role) throw new ApiError("bad_request", "`role` is required for the role action.");
    requirePermission(actor, "manage:staff_rank");
    if (!assignableRanks(actor.rank).includes(role)) throw new ApiError("forbidden", "That role exceeds your assignable rank ceiling.");
    patch = { rank: role };
    historyKind = RANK_ORDER[role] > RANK_ORDER[targetRank] ? "promotion" : "demotion";
    historyFrom = targetRank;
    historyTo = role;
    activityMessage = `Rank changed from ${targetRank} to ${role}`;
    notification = {
      kind: RANK_ORDER[role] > RANK_ORDER[targetRank] ? "promotion" : "system",
      title: `Your rank changed to ${role.replace("_", " ")}`,
    };
  } else if (action === "standing") {
    const standing = enumValue(body, "standing", STANDINGS, true)!;
    requirePermission(actor, "manage:staff_standing");
    const reason = str(body, "reason", { required: true, max: 1000 })!;
    let score: number | null = null;
    if (body.score !== undefined && body.score !== null) {
      if (typeof body.score !== "number" || !Number.isFinite(body.score) || body.score < 0 || body.score > 10) {
        throw new ApiError("bad_request", "`score` must be between 0 and 10 or null.");
      }
      score = body.score;
    }
    const notes = nullableStr(body, "notes", 2000);
    patch = {
      standing,
      standingScore: score,
      standingReason: reason,
      ...(notes !== undefined ? { standingNotes: notes } : {}),
    };
    historyKind = "standing";
    historyFrom = target.standing;
    historyTo = standing;
    activityMessage = `Standing updated to ${standing}`;
    notification = { kind: "system", title: `Your standing was updated to ${standing.replaceAll("_", " ")}` };
  } else if (action === "leave") {
    const status = enumValue(body, "status", PROFILE_STATUSES, true)!;
    if (status !== "on_leave") throw new ApiError("bad_request", "The leave action requires status `on_leave`.");
    requirePermission(actor, "manage:staff_status");
    patch = { staffStatus: "on_leave", staffStatusSince: now, staffStatusReason: note };
    historyKind = "status";
    historyFrom = target.staffStatus ?? "active";
    historyTo = "on_leave";
    activityMessage = "Staff status changed to on_leave";
  } else {
    requirePermission(actor, "manage:staff_termination");
    patch = {
      status: "terminated",
      staffStatus: "inactive",
      statusSince: new Date(),
      statusReason: note,
      tokenVersion: target.tokenVersion + 1,
    };
    historyKind = "status";
    historyFrom = target.status;
    historyTo = "terminated";
    activityMessage = "Staff account terminated";
  }

  patch.updatedAt = now;
  patch.updatedBy = actor.realAccount.id;
  const revokeSessions = action === "remove";
  const updated = await withTransaction(async (session: ClientSession | undefined) => {
    const row = await updateById<StaffAccountDoc>("staffAccounts", staffId, patch, session);
    if (!row) throw new ApiError("not_found", "Staff account not found.");
    const event: StaffHistoryDoc = {
      _id: newId("hist"),
      staffId,
      kind: historyKind,
      fromValue: historyFrom,
      toValue: historyTo,
      reason: action === "standing" ? str(body, "reason", { required: true, max: 1000 })! : note,
      occurredAt: now,
      archivedAt: null,
      createdAt: now,
      createdBy: actor.realAccount.id,
      updatedBy: null,
    };
    await insertManyDocs<StaffHistoryDoc>("staffHistory", [event], session);
    if (revokeSessions) {
      await updateManyDocs<StaffSessionDoc>("staffSessions", { staffId, revokedAt: null }, { revokedAt: now }, session);
    }
    return row;
  });

  await recordActivity({ staffId, kind: `staff_${action}`, message: activityMessage, actorId: actor.realAccount.id });
  if (notification) {
    await notifyStaff({ staffId, actorId: actor.realAccount.id, kind: notification.kind, title: notification.title });
  }
  await audit({
    req,
    actor,
    action: `staff.${action}`,
    severity: action === "remove" ? "critical" : "high",
    entityType: "staff",
    entityId: staffId,
    metadata: { role: patch.rank, standing: patch.standing, status: patch.staffStatus ?? patch.status, note },
  });

  if (action === "leave" || action === "remove") return json(req, { ok: true });
  return json(req, { staff: await staffProfile(updated, { includePrivate: true, includeContact: true }) });
});
