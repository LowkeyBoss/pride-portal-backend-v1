import { findMany, type LoginEventDoc } from "@/db";
import type { Filter } from "mongodb";
import { ApiError, clampLimit, decodeCursor, encodeCursor, json } from "@/lib/http";
import { route } from "@/lib/route";
import { requireActor } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function deviceFromUserAgent(userAgent: string | null): string | null {
  if (!userAgent) return null;
  if (/Edg\//.test(userAgent)) return "Edge";
  if (/Firefox\//.test(userAgent)) return "Firefox";
  if (/Chrome\//.test(userAgent)) return "Chrome";
  if (/Safari\//.test(userAgent)) return "Safari";
  return "Browser";
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  if (actor.impersonating || actor.invalidImpersonation) {
    throw new ApiError("forbidden", "Login history is unavailable during impersonation.");
  }
  const url = new URL(req.url);
  const limit = clampLimit(url.searchParams.get("limit"), 50);
  const cursor = decodeCursor(url.searchParams.get("cursor"));
  const showIp = actor.permissions.has("view:ip_details");
  const filter: Filter<LoginEventDoc> = { staffId: actor.realAccount.id };
  if (cursor) {
    filter.$or = [
      { createdAt: { $lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
    ];
  }
  const rows = await findMany<LoginEventDoc>("loginEvents", filter, {
    sort: { createdAt: -1, _id: -1 },
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  const records = page.map((row) => ({
    id: row.id,
    at: new Date(row.createdAt).toISOString(),
    success: row.success,
    action: row.success ? "login_success" : "login_failed",
    summary: row.success
      ? "Successful sign in"
      : `Sign-in failed${row.reason ? `: ${row.reason}` : ""}`,
    method: row.method || null,
    device: deviceFromUserAgent(row.userAgent),
    location: null,
    ...(showIp ? { ip: row.ip } : {}),
  }));
  return json(req, {
    records,
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(new Date(page[page.length - 1].createdAt), page[page.length - 1].id)
        : null,
  });
});
