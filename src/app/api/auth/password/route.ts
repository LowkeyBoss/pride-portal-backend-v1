import { updateById, updateManyDocs, withTransaction, type StaffSessionDoc } from "@/db";
import { ApiError, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, hashPassword, requireActor, verifyPassword } from "@/lib/auth";
import { audit, enforceRateLimit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req, { allowPasswordChangePending: true });
  assertMutationAllowed(req, actor);
  if (actor.impersonating) throw new ApiError("forbidden", "Cannot change passwords while impersonating.");

  const body = await readJson(req);
  const current = str(body, "currentPassword", { required: true, max: 200 })!;
  const next = str(body, "newPassword", { required: true, min: 12, max: 200 })!;

  await enforceRateLimit(`password:${actor.realAccount.id}`, 5, 15 * 60 * 1000);

  const ok = await verifyPassword(current, actor.realAccount.passwordHash);
  if (!ok) throw new ApiError("forbidden", "Current password is incorrect.");
  if (current === next) throw new ApiError("bad_request", "New password must be different.");

  const passwordHash = await hashPassword(next);
  const nextTokenVersion = actor.realAccount.tokenVersion + 1;

  // Bump the token version and revoke every OTHER session atomically so a
  // concurrent request cannot slip in with the old credentials.
  await withTransaction(async (session) => {
    await updateById(
      "staffAccounts",
      actor.realAccount.id,
      {
        passwordHash,
        mustChangePassword: false,
        tokenVersion: nextTokenVersion,
        updatedAt: new Date(),
        updatedBy: actor.realAccount.id,
      },
      session,
    );
    await updateManyDocs<StaffSessionDoc>(
      "staffSessions",
      { staffId: actor.realAccount.id, _id: { $ne: actor.sessionId } },
      { revokedAt: new Date() },
      session,
    );
    await updateById("staffSessions", actor.sessionId, { tokenVersion: nextTokenVersion }, session);
  });

  await audit({ req, actor, action: "auth.password_changed", severity: "high", entityType: "staff", entityId: actor.realAccount.id });
  return json(req, { ok: true, reauthenticationRequired: true });
});
