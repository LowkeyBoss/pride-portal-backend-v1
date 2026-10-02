import { updateById, updateManyDocs, withTransaction, type StaffSessionDoc } from "@/db";
import { ApiError, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import {
  ACCESS_TOKEN_TTL_MS,
  assertMutationAllowed,
  cookieLifetimeMs,
  createSessionToken,
  csrfCookie,
  hashPassword,
  newCsrfToken,
  requireActor,
  sessionCookie,
  sessionTimings,
  verifyPassword,
} from "@/lib/auth";
import { audit, enforceRateLimit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req, { allowPasswordChangePending: true });
  assertMutationAllowed(req, actor);
  if (actor.impersonating) throw new ApiError("forbidden", "Cannot change passwords while impersonating.");

  const body = await readJson(req);
  const current = str(body, "current", { max: 200 }) ?? str(body, "currentPassword", { required: true, max: 200 })!;
  const next = str(body, "next", { max: 200 }) ?? str(body, "newPassword", { required: true, max: 200 })!;
  if (next.length < 10 || !/[A-Za-z]/.test(next) || !/[0-9]/.test(next)) {
    throw new ApiError("bad_request", "`next` must be at least 10 characters and include letters and numbers.");
  }

  await enforceRateLimit(`password:${actor.realAccount.id}`, 5, 15 * 60 * 1000);

  const ok = await verifyPassword(current, actor.realAccount.passwordHash);
  if (!ok) throw new ApiError("forbidden", "Current password is incorrect.");
  if (current === next) throw new ApiError("bad_request", "New password must be different.");

  const passwordHash = await hashPassword(next);
  const nextTokenVersion = actor.realAccount.tokenVersion + 1;

  // Bump the token version and revoke every OTHER session atomically so a
  // concurrent request cannot slip in with the old credentials.
  const now = new Date();
  await withTransaction(async (session) => {
    await updateById(
      "staffAccounts",
      actor.realAccount.id,
      {
        passwordHash,
        mustChangePassword: false,
        tokenVersion: nextTokenVersion,
        updatedAt: now,
        updatedBy: actor.realAccount.id,
      },
      session,
    );
    await updateManyDocs<StaffSessionDoc>(
      "staffSessions",
      { staffId: actor.realAccount.id, _id: { $ne: actor.sessionId } },
      { revokedAt: now },
      session,
    );
    await updateById(
      "staffSessions",
      actor.sessionId,
      { tokenVersion: nextTokenVersion, lastSeenAt: now },
      session,
    );
  });

  await audit({ req, actor, action: "auth.password_changed", severity: "high", entityType: "staff", entityId: actor.realAccount.id });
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
