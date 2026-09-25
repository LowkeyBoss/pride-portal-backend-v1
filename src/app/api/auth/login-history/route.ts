import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { loginEvents } from "@/db/schema";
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

  const where = and(
    eq(loginEvents.staffId, actor.realAccount.id),
    cursor
      ? or(
          lt(loginEvents.createdAt, cursor.createdAt),
          and(eq(loginEvents.createdAt, cursor.createdAt), lt(loginEvents.id, cursor.id)),
        )
      : sql`true`,
  );

  const rows = await db
    .select()
    .from(loginEvents)
    .where(where)
    .orderBy(desc(loginEvents.createdAt), desc(loginEvents.id))
    .limit(limit + 1);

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
        ? encodeCursor(page[page.length - 1].createdAt, page[page.length - 1].id)
        : null,
  });
});
