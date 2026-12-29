import { json } from "@/lib/http";
import { route } from "@/lib/route";
import {
  cookieLifetimeMs,
  getActor,
  newCsrfToken,
  readCsrfCookie,
  sessionCookie,
  sessionTimings,
  csrfCookie,
  ACCESS_TOKEN_TTL_MS,
} from "@/lib/auth";
import { sessionIdentity, visibleStaff } from "@/lib/staff-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CSRF_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

export const GET = route(async (req: Request) => {
  const actor = await getActor(req);
  if (!actor) return json(req, { authenticated: false, user: null }, 200);

  let csrfToken: string | null = null;
  let issueCsrfCookie = false;
  if (actor.credential === "cookie") {
    const existing = readCsrfCookie(req);
    if (existing && CSRF_SHAPE.test(existing)) {
      csrfToken = existing;
    } else {
      csrfToken = newCsrfToken();
      issueCsrfCookie = true;
    }
  }

  const now = Date.now();
  const timing = sessionTimings(actor.session);
  const absoluteExpiry = new Date(actor.session.absoluteExpiresAt).getTime();
  const tokenExpiresAt = new Date(
    Math.min(actor.tokenExpiresAt?.getTime() ?? now + ACCESS_TOKEN_TTL_MS, absoluteExpiry),
  ).toISOString();
  const sessionExpiresAt = new Date(
    Math.min(new Date(timing.idleExpiresAt).getTime(), absoluteExpiry),
  ).toISOString();
  const pending = actor.realAccount.mustChangePassword;
  // The password gate belongs to the real staff member, not a viewed profile.
  const user = !pending && actor.impersonating
    ? (await visibleStaff(actor, [actor.account]))[0]
    : await sessionIdentity(actor.realAccount);
  const realUser = !pending && actor.impersonating ? await sessionIdentity(actor.realAccount) : null;
  const expiresAt = sessionExpiresAt < tokenExpiresAt ? sessionExpiresAt : tokenExpiresAt;
  const res = json(req, {
    authenticated: true,
    user,
    realUser,
    rank: actor.rank,
    permissions: [...actor.permissions].sort(),
    impersonating: (actor.impersonating || actor.invalidImpersonation) && actor.session.impersonatingId
      ? { id: actor.session.impersonatingId }
      : null,
    impersonationMode: actor.impersonating || actor.invalidImpersonation ? actor.impersonationMode : null,
    invalidImpersonation: actor.invalidImpersonation,
    mustChangePassword: actor.realAccount.mustChangePassword,
    csrfToken,
    expiresAt,
    sessionExpiresAt,
    tokenExpiresAt,
    tokenVersion: actor.realAccount.tokenVersion,
    session: timing,
  });
  if (issueCsrfCookie && csrfToken) {
    res.headers.append("Set-Cookie", csrfCookie(csrfToken, cookieLifetimeMs(actor.session)));
  }
  return res;
});
