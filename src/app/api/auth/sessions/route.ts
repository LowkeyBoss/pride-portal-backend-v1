import { terminate } from "@/lib/termination";
import {
  findById,
  findMany,
  findOneAndUpdateGet,
  insertDoc,
  updateById,
  updateManyDocs,
  withTransaction,
  type StaffAccountDoc,
  type StaffHistoryDoc,
  type StaffSession,
  type StaffSessionDoc,
} from "@/db";
import type { ClientSession } from "mongodb";
import { ApiError, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor } from "@/lib/auth";
import { canActOn, isRank } from "@/lib/permissions";
import { audit, getStaffOrThrow, recordActivity } from "@/lib/services";
import { IDLE_TIMEOUT_MS } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function deviceFromUserAgent(userAgent: string | null): string {
  if (!userAgent) return "Unknown device";
  const browser = /Edg\//.test(userAgent) ? "Edge"
    : /Firefox\//.test(userAgent) ? "Firefox"
    : /Chrome\//.test(userAgent) ? "Chrome"
    : /Safari\//.test(userAgent) ? "Safari"
    : "Browser";
  const platform = /Windows/i.test(userAgent) ? "Windows"
    : /Mac OS X|Macintosh/i.test(userAgent) ? "macOS"
    : /Android/i.test(userAgent) ? "Android"
    : /iPhone|iPad|iPod/i.test(userAgent) ? "iOS"
    : /Linux/i.test(userAgent) ? "Linux"
    : "Unknown platform";
  return `${browser} on ${platform}`;
}

function sessionShape(row: StaffSession, currentId: string, canViewIp: boolean) {
  const expiresAt = new Date(Math.min(
    new Date(row.absoluteExpiresAt).getTime(),
    new Date(row.lastSeenAt).getTime() + IDLE_TIMEOUT_MS,
  ));
  return {
    id: row.id,
    device: deviceFromUserAgent(row.userAgent),
    location: "Not recorded",
    issuedAt: new Date(row.createdAt).toISOString(),
    lastActive: new Date(row.lastSeenAt).toISOString(),
    expiresAt: expiresAt.toISOString(),
    current: row.id === currentId,
    tokenVersion: row.tokenVersion,
    ...(canViewIp ? { ip: row.ip } : {}),
  };
}

function assertNotImpersonating(actor: Awaited<ReturnType<typeof requireActor>>) {
  if (actor.impersonating || actor.invalidImpersonation) {
    throw new ApiError("forbidden", "Session management is unavailable during impersonation.");
  }
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertNotImpersonating(actor);
  const now = Date.now();
  const rows = await findMany<StaffSessionDoc>(
    "staffSessions",
    {
      staffId: actor.realAccount.id,
      revokedAt: null,
      absoluteExpiresAt: { $gt: new Date(now) },
    },
    { sort: { lastSeenAt: -1 } },
  );
  const active = rows.filter((row) => now - new Date(row.lastSeenAt).getTime() <= IDLE_TIMEOUT_MS);
  const canViewIp = actor.permissions.has("view:ip_details");
  return json(req, { sessions: active.map((row) => sessionShape(row, actor.sessionId, canViewIp)) });
});

/** Revoke one owned session or every other owned session. */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertNotImpersonating(actor);
  assertMutationAllowed(req, actor);
  const body = await readJson(req);
  if (body.others === true) {
    await updateManyDocs<StaffSessionDoc>(
      "staffSessions",
      { staffId: actor.realAccount.id, _id: { $ne: actor.sessionId }, revokedAt: null },
      { revokedAt: new Date() },
    );
    await audit({ req, actor, action: "auth.sessions_revoked_all", severity: "high" });
    return json(req, { ok: true });
  }
  const sessionId = str(body, "sessionId", { required: true, max: 120 })!;
  if (sessionId === actor.sessionId) throw new ApiError("bad_request", "Use sign out to revoke the current session.");
  const target = await findById<StaffSessionDoc>("staffSessions", sessionId);
  if (!target || target.staffId !== actor.realAccount.id || target.revokedAt) {
    throw new ApiError("not_found", "Session not found.");
  }
  await updateById("staffSessions", sessionId, { revokedAt: new Date() });
  await audit({ req, actor, action: "auth.session_revoked", severity: "moderate", entityId: sessionId });
  return json(req, { ok: true });
});

/** Administrative session token rotation and account-status changes. */
export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertNotImpersonating(actor);
  assertMutationAllowed(req, actor);
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true, max: 120 })!;
  if (body.status === "terminated" && body.rotateToken !== true) return terminate(req, actor, staffId, body);
  const target = await getStaffOrThrow(staffId);
  if (!isRank(target.rank) || target.archivedAt || target.status === "terminated") throw new ApiError("forbidden", "This account is protected.");
  const targetRank = target.rank;
  if (target.id === actor.realAccount.id || !canActOn(actor.rank, targetRank)) {
    throw new ApiError("forbidden", "You cannot manage sessions or account status for this staff member.");
  }

  if (body.rotateToken === true) {
    if (body.status !== undefined) throw new ApiError("bad_request", "Choose token rotation or account status, not both.");
    if (!actor.permissions.has("manage:admin_sessions") && actor.rank !== "owner") {
      throw new ApiError("forbidden", "Missing required permission: manage:admin_sessions.");
    }
    const now = new Date();
    const nextVersion = target.tokenVersion + 1;
    const rotated = await withTransaction(async (session) => {
      const row = await findOneAndUpdateGet<StaffAccountDoc>(
        "staffAccounts",
        { _id: staffId, rank: targetRank, status: target.status, archivedAt: null, tokenVersion: target.tokenVersion },
        { tokenVersion: nextVersion, updatedAt: now, updatedBy: actor.realAccount.id },
        session,
      );
      if (!row) throw new ApiError("conflict", "The staff account changed; refresh and try again.");
      await updateManyDocs<StaffSessionDoc>("staffSessions", { staffId, revokedAt: null }, { revokedAt: now }, session);
      return row;
    });
    await audit({ req, actor, action: "auth.token_rotated", severity: "critical", entityType: "staff", entityId: staffId });
    return json(req, { ok: true, tokenVersion: rotated.tokenVersion });
  }

  const status = enumValue(body, "status", ["active", "disabled"] as const, true)!;
  const reason = str(body, "reason", { required: true, max: 1000 })!;
  if (!actor.permissions.has("manage:staff_status") && actor.rank !== "owner") {
    throw new ApiError("forbidden", "Missing required permission: manage:staff_status.");
  }

  const now = new Date();
  const nextVersion = target.tokenVersion + 1;
  await withTransaction(async (session) => {
    const row = await findOneAndUpdateGet<StaffAccountDoc>(
      "staffAccounts",
      { _id: staffId, rank: targetRank, status: target.status, archivedAt: null, tokenVersion: target.tokenVersion },
      {
        status,
        statusReason: reason,
        statusSince: now,
        tokenVersion: nextVersion,
        updatedAt: now,
        updatedBy: actor.realAccount.id,
      },
      session,
    );
    if (!row) throw new ApiError("conflict", "The staff account changed; refresh and try again.");
    await updateManyDocs<StaffSessionDoc>("staffSessions", { staffId, revokedAt: null }, { revokedAt: now }, session);
    await insertManyHistory(staffId, target.status, status, reason, actor.realAccount.id, now, session);
  });
  await recordActivity({ staffId, kind: "account_status", message: `Account status changed to ${status}`, actorId: actor.realAccount.id });
  await audit({ req, actor, action: "staff.account_status_changed", severity: "critical", entityType: "staff", entityId: staffId, metadata: { status, reason } });
  return json(req, { ok: true });
});

async function insertManyHistory(
  staffId: string,
  fromValue: string,
  toValue: string,
  reason: string,
  actorId: string,
  now: Date,
  session: ClientSession | undefined,
) {
  const row: StaffHistoryDoc = {
    _id: newId("hist"),
    staffId,
    kind: "status",
    fromValue,
    toValue,
    reason,
    occurredAt: now,
    archivedAt: null,
    createdAt: now,
    createdBy: actorId,
    updatedBy: null,
  };
  await insertDoc<StaffHistoryDoc>("staffHistory", row, session);
}

/** Compatibility endpoint: revoke-by-query used by older internal callers. */
export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertNotImpersonating(actor);
  assertMutationAllowed(req, actor);
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const row = await findById<StaffSessionDoc>("staffSessions", id);
  if (!row || row.staffId !== actor.realAccount.id || row.revokedAt) throw new ApiError("not_found", "Session not found.");
  if (id === actor.sessionId) throw new ApiError("bad_request", "Use sign out to revoke the current session.");
  await updateById("staffSessions", id, { revokedAt: new Date() });
  await audit({ req, actor, action: "auth.session_revoked", severity: "moderate", entityId: id });
  return json(req, { ok: true });
});
