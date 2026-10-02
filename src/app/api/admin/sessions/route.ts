import {
  findMany,
  findOneAndUpdateGet,
  updateById,
  updateManyDocs,
  withTransaction,
  type StaffAccountDoc,
  type StaffSession,
  type StaffSessionDoc,
} from "@/db";
import { ApiError, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission, IDLE_TIMEOUT_MS } from "@/lib/auth";
import { canActOn, isRank } from "@/lib/permissions";
import { audit, getStaffOrThrow } from "@/lib/services";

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

function canManageAccount(actor: Awaited<ReturnType<typeof requireActor>>, account: { id: string; rank: string }) {
  return account.id !== actor.realAccount.id && isRank(account.rank) && canActOn(actor.rank, account.rank);
}

function sessionRow(row: StaffSession, tokenVersion: number, showIp: boolean) {
  const expiresAt = new Date(Math.min(
    new Date(row.absoluteExpiresAt).getTime(),
    new Date(row.lastSeenAt).getTime() + IDLE_TIMEOUT_MS,
  ));
  return {
    id: row.id,
    userId: row.staffId,
    device: deviceFromUserAgent(row.userAgent),
    location: "Not recorded",
    issuedAt: new Date(row.createdAt).toISOString(),
    lastActive: new Date(row.lastSeenAt).toISOString(),
    expiresAt: expiresAt.toISOString(),
    tokenVersion: row.tokenVersion,
    stale: row.tokenVersion !== tokenVersion,
    ...(showIp ? { ip: row.ip } : {}),
  };
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  if (actor.impersonating || actor.invalidImpersonation) throw new ApiError("forbidden", "Admin session management is unavailable during impersonation.");
  requirePermission(actor, "view:admin_sessions");
  const showIp = actor.permissions.has("view:ip_details");
  const now = Date.now();
  const [accounts, rows] = await Promise.all([
    findMany<StaffAccountDoc>("staffAccounts", { archivedAt: null }, { sort: { staffCode: 1 } }),
    findMany<StaffSessionDoc>("staffSessions", {
      revokedAt: null,
      absoluteExpiresAt: { $gt: new Date(now) },
    }, { sort: { lastSeenAt: -1 }, limit: 500 }),
  ]);
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const activeRows = rows.filter((row) =>
    now - new Date(row.lastSeenAt).getTime() <= IDLE_TIMEOUT_MS && accountById.has(row.staffId),
  );
  const accountSummaries = accounts.map((account) => ({
    id: account.id,
    modId: account.staffCode,
    username: account.username,
    displayName: account.displayName,
    avatar: account.avatarUrl,
    rank: account.rank,
    status: account.status,
    tokenVersion: account.tokenVersion,
    self: account.id === actor.realAccount.id,
    manageable: canManageAccount(actor, account),
  }));
  const sessions = activeRows.map((row) => {
    const account = accountById.get(row.staffId)!;
    return {
      ...sessionRow(row, account.tokenVersion, showIp),
      current: row.id === actor.sessionId,
    };
  });
  const canManage = actor.permissions.has("manage:admin_sessions");
  return json(req, { accounts: accountSummaries, sessions, canManage, canViewIp: showIp });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  if (actor.impersonating || actor.invalidImpersonation) throw new ApiError("forbidden", "Admin session management is unavailable during impersonation.");
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:admin_sessions");
  const body = await readJson(req);
  const action = str(body, "action", { required: true, max: 30 })!;
  const now = new Date();

  if (action === "revoke") {
    const sessionId = str(body, "sessionId", { required: true, max: 120 })!;
    const [sessionRows] = await Promise.all([
      findMany<StaffSessionDoc>("staffSessions", { _id: sessionId, revokedAt: null }),
    ]);
    const targetSession = sessionRows[0];
    if (!targetSession) throw new ApiError("not_found", "Session not found.");
    if (targetSession.id === actor.sessionId) throw new ApiError("bad_request", "You cannot revoke the current session from this page.");
    const target = await getStaffOrThrow(targetSession.staffId);
    if (!canManageAccount(actor, target)) throw new ApiError("forbidden", "Target is at or above your rank.");
    await updateById("staffSessions", sessionId, { revokedAt: now });
    await audit({ req, actor, action: "admin.session_revoked", severity: "critical", entityType: "staff_session", entityId: sessionId });
    return json(req, { ok: true });
  }

  if (action !== "revoke_account") throw new ApiError("bad_request", "`action` must be revoke or revoke_account.");
  const staffId = str(body, "staffId", { required: true, max: 120 })!;
  const target = await getStaffOrThrow(staffId);
  if (!canManageAccount(actor, target)) throw new ApiError("forbidden", "Target is at or above your rank.");
  let revoked = 0;
  await withTransaction(async (session) => {
    revoked = await updateManyDocs<StaffSessionDoc>(
      "staffSessions",
      { staffId, revokedAt: null, ...(staffId === actor.realAccount.id ? { _id: { $ne: actor.sessionId } } : {}) },
      { revokedAt: now },
      session,
    );
    if (staffId !== actor.realAccount.id) {
      const updated = await findOneAndUpdateGet<StaffAccountDoc>(
        "staffAccounts",
        { _id: staffId, tokenVersion: target.tokenVersion },
        { tokenVersion: target.tokenVersion + 1, updatedAt: now, updatedBy: actor.realAccount.id },
        session,
      );
      if (!updated) throw new ApiError("conflict", "The staff account changed; refresh and try again.");
    }
  });
  await audit({ req, actor, action: "admin.sessions_revoked_account", severity: "critical", entityType: "staff", entityId: staffId, metadata: { revoked } });
  return json(req, { ok: true, revoked });
});
