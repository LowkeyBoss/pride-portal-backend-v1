import { initializeBootstrap } from "@/lib/bootstrap-execution";
import { rethrowBootstrapError } from "@/lib/bootstrap-target";
import { json } from "@/lib/http";
import { route } from "@/lib/route";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  try {
    return json(req, await initializeBootstrap(req));
  } catch (err) {
    rethrowBootstrapError(err);
  }
});
