import { json } from "@/lib/http";
import { route } from "@/lib/route";
import { getActor, publicStaff, sessionTimings } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await getActor(req);
  if (!actor) return json(req, { authenticated: false, user: null }, 200);
  return json(req, {
    authenticated: true,
    user: publicStaff(actor.account, { includePrivate: true, includeContact: true }),
    realUser: actor.impersonating
      ? publicStaff(actor.realAccount, { includePrivate: true, includeContact: true })
      : null,
    rank: actor.rank,
    permissions: [...actor.permissions].sort(),
    impersonating: actor.impersonating,
    impersonationMode: actor.impersonationMode,
    mustChangePassword: actor.realAccount.mustChangePassword,
    session: sessionTimings(actor.session),
  });
});
