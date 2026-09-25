import {
  countDocs,
  findMany,
  updateManyDocs,
  type NotificationDoc,
} from "@/db";
import type { Filter } from "mongodb";
import { ApiError, boolValue, clampLimit, decodeCursor, encodeCursor, json, readJson } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:notifications");
  const url = new URL(req.url);
  const limit = clampLimit(url.searchParams.get("limit"));
  const cursor = decodeCursor(url.searchParams.get("cursor"));
  const unreadOnly = url.searchParams.get("unreadOnly") === "true";

  const filter: Filter<NotificationDoc> = { staffId: actor.account.id };
  if (unreadOnly) filter.readAt = null;
  if (cursor) {
    filter.$or = [
      { createdAt: { $lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
    ];
  }

  const rows = await findMany<NotificationDoc>("notifications", filter, {
    sort: { createdAt: -1, _id: -1 },
    limit: limit + 1,
  });

  const page = rows.slice(0, limit);
  const unreadCount = await countDocs<NotificationDoc>("notifications", {
    staffId: actor.account.id,
    readAt: null,
  });

  return json(req, {
    items: page,
    unreadCount,
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(new Date(page[page.length - 1].createdAt), page[page.length - 1].id)
        : null,
  });
});

/** Mark notifications read/unread. Users may only touch their own rows. */
export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:notifications");
  const body = await readJson(req);
  const all = boolValue(body, "all") ?? false;
  const read = boolValue(body, "read") ?? true;
  const ids = Array.isArray(body.ids) ? (body.ids as unknown[]).map((v) => String(v)) : [];
  if (!all && !ids.length) throw new ApiError("bad_request", "Provide `ids` or `all: true`.");
  if (ids.length > 500) throw new ApiError("bad_request", "Too many ids in one request.");

  await updateManyDocs<NotificationDoc>(
    "notifications",
    { staffId: actor.account.id, ...(all ? {} : { _id: { $in: ids } }) },
    { readAt: read ? new Date() : null },
  );
  return json(req, { ok: true });
});
