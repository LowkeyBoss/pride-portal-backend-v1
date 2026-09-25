import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { staffAccounts, staffSessions } from "@/db/schema";
import { ApiError, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, hashPassword, requireActor, verifyPassword } from "@/lib/auth";
import { audit, enforceRateLimit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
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
  await db
    .update(staffAccounts)
    .set({
      passwordHash,
      mustChangePassword: false,
      tokenVersion: actor.realAccount.tokenVersion + 1,
      updatedAt: new Date(),
      updatedBy: actor.realAccount.id,
    })
    .where(eq(staffAccounts.id, actor.realAccount.id));

  // Invalidate every other session for this account.
  await db
    .update(staffSessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(staffSessions.staffId, actor.realAccount.id), ne(staffSessions.id, actor.sessionId)));
  await db
    .update(staffSessions)
    .set({ tokenVersion: actor.realAccount.tokenVersion + 1 })
    .where(eq(staffSessions.id, actor.sessionId));

  await audit({ req, actor, action: "auth.password_changed", severity: "high", entityType: "staff", entityId: actor.realAccount.id });
  return json(req, { ok: true, reauthenticationRequired: true });
});
