import { updateById } from "@/db";
import { json } from "@/lib/http";
import { route } from "@/lib/route";
import {
  assertMutationAllowed,
  cookieLifetimeMs,
  createSessionToken,
  csrfCookie,
  newCsrfToken,
  requireActor,
  sessionCookie,
  sessionTimings,
  ACCESS_TOKEN_TTL_MS,
} from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Renews the access token + idle timer. Never extends the absolute lifetime. */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req, { allowPasswordChangePending: true });
  assertMutationAllowed(req, null);
  const now = new Date();
  await updateById("staffSessions", actor.sessionId, { lastSeenAt: now });

  const token = createSessionToken(actor.sessionId, actor.realAccount.tokenVersion);
  // Never extends the absolute lifetime; a non-"remember me" session stays a
  // browser-session cookie.
  const lifetime = cookieLifetimeMs(actor.session, now.getTime());
  const csrf = newCsrfToken();
  const timing = sessionTimings({ ...actor.session, lastSeenAt: now });
  const absolute = new Date(actor.session.absoluteExpiresAt).getTime();
  const tokenExpiresAt = new Date(Math.min(now.getTime() + ACCESS_TOKEN_TTL_MS, absolute)).toISOString();
  const sessionExpiresAt = new Date(Math.min(new Date(timing.idleExpiresAt).getTime(), absolute)).toISOString();
  const res = json(req, {
    ok: true,
    csrfToken: csrf,
    accessToken: token,
    tokenType: "Bearer",
    expiresAt: sessionExpiresAt < tokenExpiresAt ? sessionExpiresAt : tokenExpiresAt,
    tokenExpiresAt,
    sessionExpiresAt,
    tokenVersion: actor.realAccount.tokenVersion,
    session: timing,
  });
  res.headers.append("Set-Cookie", sessionCookie(token, lifetime));
  res.headers.append("Set-Cookie", csrfCookie(csrf, lifetime));
  return res;
});
