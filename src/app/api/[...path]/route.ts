import { ApiError } from "@/lib/http";
import { route } from "@/lib/route";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Catch-all for unmatched /api/* paths. Specific routes always win over this
 * one, so it only ever sees paths that do not exist (including intentionally
 * unavailable ones such as /api/setup or /api/auth/reset). It exists so API
 * clients get the standard JSON error contract — `{ error, code }` with a 404
 * and CORS headers — instead of Next's HTML 404 page.
 */
const notFound = route(async () => {
  throw new ApiError("not_found", "No such API route.");
});

export const GET = notFound;
export const POST = notFound;
export const PUT = notFound;
export const PATCH = notFound;
export const DELETE = notFound;
