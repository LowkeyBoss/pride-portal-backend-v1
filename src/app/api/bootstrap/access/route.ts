import { createBootstrapAccess } from "@/lib/bootstrap-execution";
import { bootstrapAccessCookie, rethrowBootstrapError } from "@/lib/bootstrap-target";
import { json } from "@/lib/http";
import { route } from "@/lib/route";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  try {
    const access = await createBootstrapAccess(req);
    const res = json(req, { ok: true, expiresAt: access.expiresAt });
    res.headers.append("Set-Cookie", bootstrapAccessCookie(access.token));
    return res;
  } catch (err) {
    rethrowBootstrapError(err);
  }
});
