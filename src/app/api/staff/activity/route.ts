import { findMany, type StaffActivityDoc } from "@/db";
import type { Filter } from "mongodb";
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

  const filter: Filter<StaffActivityDoc> = {};
  if (staffId) filter.staffId = staffId;
  else if (!canSeeAll) filter.staffId = actor.account.id;
  if (!canSeeAll || !actor.permissions.has("view:staff_notes")) filter.visibility = "staff";
  if (actor.rank !== "owner") filter.kind = { $ne: "staff_remove" };
  if (cursor) {
    filter.$or = [
      { createdAt: { $lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
    ];
  }

  const rows = await findMany<StaffActivityDoc>("staffActivity", filter, {
    sort: { createdAt: -1, _id: -1 },
    limit: limit + 1,
  });

  const page = rows.slice(0, limit);
  return json(req, {
    items: page,
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(new Date(page[page.length - 1].createdAt), page[page.length - 1].id)
        : null,
  });
});
