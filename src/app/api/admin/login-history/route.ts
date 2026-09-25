import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { loginEvents, staffAccounts } from "@/db/schema";
import { clampLimit, decodeCursor, encodeCursor, json } from "@/lib/http";
import { route } from "@/lib/route";
import { publicStaff, requireActor, requirePermission } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:login_history");
  const url = new URL(req.url);
  const limit = clampLimit(url.searchParams.get("limit"));
  const cursor = decodeCursor(url.searchParams.get("cursor"));
  const staffId = url.searchParams.get("staffId");
  const showIp = actor.permissions.has("view:ip_details");

  const rows = await db
    .select({ event: loginEvents, staff: staffAccounts })
    .from(loginEvents)
    .leftJoin(staffAccounts, eq(staffAccounts.id, loginEvents.staffId))
    .where(
      and(
        staffId ? eq(loginEvents.staffId, staffId) : sql`true`,
        cursor
          ? or(
              lt(loginEvents.createdAt, cursor.createdAt),
              and(eq(loginEvents.createdAt, cursor.createdAt), lt(loginEvents.id, cursor.id)),
            )
          : sql`true`,
      ),
    )
    .orderBy(desc(loginEvents.createdAt), desc(loginEvents.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  return json(req, {
    items: page.map((r) => ({
      ...r.event,
      ip: showIp ? r.event.ip : null,
      staff: r.staff ? publicStaff(r.staff) : null,
    })),
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(page[page.length - 1].event.createdAt, page[page.length - 1].event.id)
        : null,
  });
});
