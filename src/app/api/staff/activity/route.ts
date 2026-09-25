import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { staffActivity } from "@/db/schema";
import { ApiError, clampLimit, decodeCursor, encodeCursor, json } from "@/lib/http";
import { route } from "@/lib/route";
import { requireActor, requirePermission } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:staff_activity");
  const url = new URL(req.url);
  const limit = clampLimit(url.searchParams.get("limit"));
  const cursor = decodeCursor(url.searchParams.get("cursor"));
  const staffId = url.searchParams.get("staffId");
  const canSeeAll = actor.permissions.has("view:staff_activity_all");

  if (staffId && staffId !== actor.account.id && !canSeeAll) {
    throw new ApiError("forbidden", "Missing required permission: view:staff_activity_all.");
  }

  const rows = await db
    .select()
    .from(staffActivity)
    .where(
      and(
        staffId ? eq(staffActivity.staffId, staffId) : canSeeAll ? sql`true` : eq(staffActivity.staffId, actor.account.id),
        canSeeAll ? sql`true` : eq(staffActivity.visibility, "staff"),
        cursor
          ? or(
              lt(staffActivity.createdAt, cursor.createdAt),
              and(eq(staffActivity.createdAt, cursor.createdAt), lt(staffActivity.id, cursor.id)),
            )
          : sql`true`,
      ),
    )
    .orderBy(desc(staffActivity.createdAt), desc(staffActivity.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  return json(req, {
    items: page,
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(page[page.length - 1].createdAt, page[page.length - 1].id)
        : null,
  });
});
