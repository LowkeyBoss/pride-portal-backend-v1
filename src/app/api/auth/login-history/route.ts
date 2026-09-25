import { findMany, type LoginEventDoc } from "@/db";
import type { Filter } from "mongodb";
import { clampLimit, decodeCursor, encodeCursor, json } from "@/lib/http";
import { route } from "@/lib/route";
import { requireActor } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  const url = new URL(req.url);
  const limit = clampLimit(url.searchParams.get("limit"));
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
  return json(req, {
    items: page.map((r) => ({
      id: r.id,
      success: r.success,
      reason: r.reason,
      method: r.method,
      userAgent: r.userAgent,
      ip: showIp ? r.ip : null,
      createdAt: r.createdAt,
    })),
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(new Date(page[page.length - 1].createdAt), page[page.length - 1].id)
        : null,
  });
});
