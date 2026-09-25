import { updateById } from "@/db";
import { json } from "@/lib/http";
import { route } from "@/lib/route";
import { assertOriginAllowed, clearCookies, getActor } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  // Forced-logout CSRF guard. Deliberately NOT the double-submit CSRF token:
  // a stale/rotated CSRF cookie must never trap a user in a session they
  // cannot end. The Origin check is sufficient — browsers always attach
  // Origin to cross-site POSTs, and SameSite cookies do the rest.
  assertOriginAllowed(req);
  const actor = await getActor(req);
  if (actor) {
    await updateById("staffSessions", actor.sessionId, { revokedAt: new Date() });
    await audit({ req, actor, action: "auth.logout", severity: "low" });
  }
  const res = json(req, { ok: true });
  for (const c of clearCookies()) res.headers.append("Set-Cookie", c);
  return res;
});
