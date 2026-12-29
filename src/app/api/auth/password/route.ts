import {
  findOneAndUpdateGet,
  updateManyDocs,
  withTransaction,
  type StaffAccountDoc,
  type StaffSessionDoc,
} from "@/db";
import { ApiError, json, readJson } from "@/lib/http";
import { route } from "@/lib/route";
import {
  ACCESS_TOKEN_TTL_MS,
  assertMutationAllowed,
  cookieLifetimeMs,
  createSessionToken,
  csrfCookie,
  hashPassword,
  newCsrfToken,
  newPasswordInput,
  passwordInput,
  requireActor,
  sessionCookie,
  sessionTimings,
  verifyPassword,
} from "@/lib/auth";
import { enforceRateLimit, writeAudit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req, { allowPasswordChangePending: true });
  assertMutationAllowed(req, actor);
  if (actor.impersonating) throw new ApiError("forbidden", "Cannot change passwords while impersonating.");

  const body = await readJson(req);
  const current = passwordInput(body, "current", "currentPassword");
  const next = newPasswordInput(body, "next", "newPassword");

  await enforceRateLimit(`password:${actor.realAccount.id}`, 5, 15 * 60 * 1000);

  const ok = await verifyPassword(current, actor.realAccount.passwordHash);
  if (!ok) throw new ApiError("forbidden", "Current password is incorrect.");
  if (current.trim() === next.trim()) throw new ApiError("bad_request", "New password must be different.");

  const passwordHash = await hashPassword(next);
  const nextTokenVersion = actor.realAccount.tokenVersion + 1;

  // Bump the token version and revoke every OTHER session atomically so a
  // concurrent request cannot slip in with the old credentials.
  const now = new Date();
  await withTransaction(async (session) => {
    // Only one replacement may consume a given password version, including
    // when two first-login tabs race or the transaction callback is retried.
    const updated = await findOneAndUpdateGet<StaffAccountDoc>(
      "staffAccounts",
      { _id: actor.realAccount.id, tokenVersion: actor.realAccount.tokenVersion, status: "active", archivedAt: null },
      {
        passwordHash,
        mustChangePassword: false,
        passwordChangedAt: now,
        tokenVersion: nextTokenVersion,
        updatedAt: now,
        updatedBy: actor.realAccount.id,
      },
      session,
    );
    if (!updated) throw new ApiError("token_version", "This session is no longer valid.");
    await updateManyDocs<StaffSessionDoc>(
      "staffSessions",
      { staffId: actor.realAccount.id, _id: { $ne: actor.sessionId }, revokedAt: null },
      { revokedAt: now },
      session,
    );
    const refreshed = await findOneAndUpdateGet<StaffSessionDoc>(
      "staffSessions",
      { _id: actor.sessionId, staffId: actor.realAccount.id, tokenVersion: actor.realAccount.tokenVersion, revokedAt: null },
      { tokenVersion: nextTokenVersion, lastSeenAt: now },
      session,
    );
    if (!refreshed) throw new ApiError("token_version", "This session is no longer valid.");
    await writeAudit({
      req, actor, action: "auth.password_changed", severity: "high", entityType: "staff", entityId: actor.realAccount.id,
    }, session);
  });
  const token = createSessionToken(actor.sessionId, nextTokenVersion);
  const csrf = newCsrfToken();
  const lifetime = cookieLifetimeMs(actor.session, now.getTime());
  const timing = sessionTimings({ ...actor.session, tokenVersion: nextTokenVersion, lastSeenAt: now });
  const absolute = new Date(actor.session.absoluteExpiresAt).getTime();
  const tokenExpiresAt = new Date(Math.min(now.getTime() + ACCESS_TOKEN_TTL_MS, absolute)).toISOString();
  const sessionExpiresAt = new Date(Math.min(new Date(timing.idleExpiresAt).getTime(), absolute)).toISOString();
  const res = json(req, {
    ok: true,
    csrfToken: csrf,
    tokenVersion: nextTokenVersion,
    tokenExpiresAt,
    sessionExpiresAt,
  });
  res.headers.append("Set-Cookie", sessionCookie(token, lifetime));
  res.headers.append("Set-Cookie", csrfCookie(csrf, lifetime));
  return res;
});
