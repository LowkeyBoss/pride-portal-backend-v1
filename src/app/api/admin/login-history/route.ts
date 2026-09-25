import { findMany, type LoginEventDoc, type StaffAccountDoc } from "@/db";
import type { Filter } from "mongodb";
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

  const filter: Filter<LoginEventDoc> = {};
  if (staffId) filter.staffId = staffId;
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
  const staffIds = [...new Set(page.map((r) => r.staffId).filter((v): v is string => Boolean(v)))];
  const staffRows = staffIds.length
    ? await findMany<StaffAccountDoc>("staffAccounts", { _id: { $in: staffIds } })
    : [];
  const staffById = new Map(staffRows.map((s) => [s.id, s]));

  return json(req, {
    items: page.map((r) => ({
      ...r,
      ip: showIp ? r.ip : null,
      staff: r.staffId && staffById.has(r.staffId) ? publicStaff(staffById.get(r.staffId)!) : null,
    })),
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(new Date(page[page.length - 1].createdAt), page[page.length - 1].id)
        : null,
  });
});
