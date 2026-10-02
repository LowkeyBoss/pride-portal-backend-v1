import { insertDoc, updateById, type LoginEventDoc } from "@/db";
import { ApiError, boolValue, clientIp, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import {
  assertMutationAllowed,
  createSession,
  csrfCookie,
  sessionCookie,
  equalizeLoginTiming,
  verifyPassword,
  ACCESS_TOKEN_TTL_MS,
  sessionTimings,
} from "@/lib/auth";
import { audit, enforceRateLimit, staffByUsername } from "@/lib/services";
import { staffProfile } from "@/lib/staff-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function logAttempt(params: {
  staffId?: string | null;
  identifier: string;
  success: boolean;
  reason?: string;
  sessionId?: string | null;
  req: Request;
}) {
  await insertDoc<LoginEventDoc>("loginEvents", {
    _id: newId("login"),
    staffId: params.staffId ?? null,
    identifier: params.identifier,
    success: params.success,
    reason: params.reason ?? null,
    ip: clientIp(params.req),
    userAgent: params.req.headers.get("user-agent"),
  method: "password",
  sessionId: params.sessionId ?? null,
  createdAt: new Date(),
  });
}

export const POST = route(async (req: Request) => {
  assertMutationAllowed(req, null, { skipCsrf: true });
  const body = await readJson(req);
  const identifier = str(body, "username", { required: true, max: 120 })!.toLowerCase();
  const password = str(body, "password", { required: true, max: 200 })!;
  // "Remember me": absent/true -> persistent cookies (12h absolute lifetime);
  // false -> browser-session cookies that die when the browser closes.
  const remember = boolValue(body, "remember");

  await enforceRateLimit(`login:ip:${clientIp(req) ?? "unknown"}`, 20, 10 * 60 * 1000);
  await enforceRateLimit(`login:id:${identifier}`, 8, 10 * 60 * 1000);

  const account = await staffByUsername(identifier);

  if (!account || account.archivedAt) {
    // Spend the same scrypt work a real password comparison would, so an
    // unknown username is indistinguishable from a wrong password. Without
    // this, response timing reveals which usernames exist (user enumeration).
    await equalizeLoginTiming(password);
    await logAttempt({ identifier, success: false, reason: "unknown_account", req });
    throw new ApiError("invalid_credentials", "Invalid username or password.");
  }
  const ok = await verifyPassword(password, account.passwordHash);
  if (!ok) {
    await logAttempt({ staffId: account.id, identifier, success: false, reason: "bad_password", req });
    await audit({ req, actorId: account.id, action: "auth.login_failed", severity: "moderate" });
    throw new ApiError("invalid_credentials", "Invalid username or password.");
  }
  if (account.status !== "active") {
    const code = account.status === "terminated" ? "account_terminated" : "account_disabled";
    await logAttempt({ staffId: account.id, identifier, success: false, reason: account.status, req });
    throw new ApiError(code, "This account is not active.", {
      reason: (account as typeof account & { statusReason?: string | null }).statusReason ?? null,
      since: account.statusSince ? new Date(account.statusSince).toISOString() : null,
    });
  }

  const session = await createSession(req, account, undefined, { persistent: remember !== false });
  await logAttempt({ staffId: account.id, identifier, success: true, sessionId: session.sessionId, req });
  await audit({ req, actorId: account.id, action: "auth.login", severity: "moderate", entityType: "staff", entityId: account.id });
  await updateById("staffAccounts", account.id, { lastActiveAt: new Date() });

  const timing = sessionTimings({
    id: session.sessionId,
    staffId: account.id,
    tokenVersion: account.tokenVersion,
    createdAt: new Date(),
    lastSeenAt: new Date(),
    absoluteExpiresAt: session.absoluteExpiresAt,
    revokedAt: null,
    userAgent: req.headers.get("user-agent"),
    ip: clientIp(req),
    label: null,
    trusted: false,
    impersonatingId: null,
    impersonationMode: null,
    impersonationStartedAt: null,
    persistent: session.persistent,
  });
  const tokenExpiresAt = new Date(Math.min(Date.now() + ACCESS_TOKEN_TTL_MS, session.absoluteExpiresAt.getTime())).toISOString();
  const sessionExpiresAt = new Date(Math.min(new Date(timing.idleExpiresAt).getTime(), session.absoluteExpiresAt.getTime())).toISOString();
  const expiresAt = sessionExpiresAt < tokenExpiresAt ? sessionExpiresAt : tokenExpiresAt;
  const user = await staffProfile(account, { includePrivate: true, includeContact: true });
  const res = json(req, {
    user,
    mustChangePassword: account.mustChangePassword,
    csrfToken: session.csrf,
    expiresAt,
    sessionExpiresAt,
    tokenExpiresAt,
    tokenVersion: account.tokenVersion,
    absoluteExpiresAt: session.absoluteExpiresAt.toISOString(),
    // Bearer credential for non-browser clients (browsers should use the HttpOnly cookie).
    accessToken: session.token,
    tokenType: "Bearer",
  });
  const lifetime = session.persistent ? undefined : null; // undefined -> default 12h, null -> session cookie
  res.headers.append("Set-Cookie", sessionCookie(session.token, lifetime));
  res.headers.append("Set-Cookie", csrfCookie(session.csrf, lifetime));
  return res;
});
