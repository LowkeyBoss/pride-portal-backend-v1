import { eq } from "drizzle-orm";
import { db } from "@/db";
import { loginEvents, staffAccounts } from "@/db/schema";
import { ApiError, clientIp, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import {
  assertMutationAllowed,
  createSession,
  csrfCookie,
  sessionCookie,
  publicStaff,
  verifyPassword,
} from "@/lib/auth";
import { audit, enforceRateLimit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function logAttempt(params: {
  staffId?: string | null;
  identifier: string;
  success: boolean;
  reason?: string;
  req: Request;
}) {
  await db.insert(loginEvents).values({
    id: newId("login"),
    staffId: params.staffId ?? null,
    identifier: params.identifier,
    success: params.success,
    reason: params.reason ?? null,
    ip: clientIp(params.req),
    userAgent: params.req.headers.get("user-agent"),
  });
}

export const POST = route(async (req: Request) => {
  assertMutationAllowed(req, null);
  const body = await readJson(req);
  const identifier = str(body, "username", { required: true, max: 120 })!.toLowerCase();
  const password = str(body, "password", { required: true, max: 200 })!;

  await enforceRateLimit(`login:ip:${clientIp(req) ?? "unknown"}`, 20, 10 * 60 * 1000);
  await enforceRateLimit(`login:id:${identifier}`, 8, 10 * 60 * 1000);

  const [account] = await db
    .select()
    .from(staffAccounts)
    .where(eq(staffAccounts.username, identifier));

  if (!account || account.archivedAt) {
    await logAttempt({ identifier, success: false, reason: "unknown_account", req });
    throw new ApiError("unauthorized", "Invalid username or password.");
  }
  const ok = await verifyPassword(password, account.passwordHash);
  if (!ok) {
    await logAttempt({ staffId: account.id, identifier, success: false, reason: "bad_password", req });
    await audit({ req, actorId: account.id, action: "auth.login_failed", severity: "moderate" });
    throw new ApiError("unauthorized", "Invalid username or password.");
  }
  if (account.status !== "active") {
    await logAttempt({ staffId: account.id, identifier, success: false, reason: account.status, req });
    throw new ApiError("locked", "This account is not active.");
  }

  const session = await createSession(req, account);
  await logAttempt({ staffId: account.id, identifier, success: true, req });
  await audit({ req, actorId: account.id, action: "auth.login", severity: "moderate", entityType: "staff", entityId: account.id });
  await db
    .update(staffAccounts)
    .set({ lastActiveAt: new Date() })
    .where(eq(staffAccounts.id, account.id));

  const res = json(req, {
    user: publicStaff(account, { includePrivate: true, includeContact: true }),
    mustChangePassword: account.mustChangePassword,
    csrfToken: session.csrf,
    absoluteExpiresAt: session.absoluteExpiresAt.toISOString(),
  });
  res.headers.append("Set-Cookie", sessionCookie(session.token));
  res.headers.append("Set-Cookie", csrfCookie(session.csrf));
  return res;
});
