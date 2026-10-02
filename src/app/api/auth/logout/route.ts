import { updateById } from "@/db";
import { ApiError, json } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, clearCookies, getActor } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  // Logout remains available in read-only impersonation and during forced
  // password change, but still uses the normal CSRF/origin guard. A disabled
  // or stale session is already unauthenticated for API access; always clear
  // its browser cookies rather than trapping the browser in that state.
  assertMutationAllowed(req, null);
  let actor = null;
  try {
    actor = await getActor(req);
  } catch (err) {
    if (!(err instanceof ApiError) || !["account_disabled", "account_terminated", "token_version"].includes(err.code)) {
      throw err;
    }
  }
  if (actor) {
    await updateById("staffSessions", actor.sessionId, { revokedAt: new Date() });
    await audit({ req, actor, action: "auth.logout", severity: "low" });
  }
  const res = json(req, { ok: true });
  for (const cookie of clearCookies()) res.headers.append("Set-Cookie", cookie);
  return res;
});
