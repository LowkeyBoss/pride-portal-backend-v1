import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { notifications } from "@/db/schema";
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

  const rows = await db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.staffId, actor.account.id),
        unreadOnly ? isNull(notifications.readAt) : sql`true`,
        cursor
          ? or(
              lt(notifications.createdAt, cursor.createdAt),
              and(eq(notifications.createdAt, cursor.createdAt), lt(notifications.id, cursor.id)),
            )
          : sql`true`,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const [unread] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.staffId, actor.account.id), isNull(notifications.readAt)));

  return json(req, {
    items: page,
    unreadCount: unread?.count ?? 0,
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(page[page.length - 1].createdAt, page[page.length - 1].id)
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
  const ids = Array.isArray(body.ids) ? (body.ids as string[]).map(String) : [];
  if (!all && !ids.length) throw new ApiError("bad_request", "Provide `ids` or `all: true`.");

  await db
    .update(notifications)
    .set({ readAt: read ? new Date() : null })
    .where(
      and(
        eq(notifications.staffId, actor.account.id),
        all ? sql`true` : inArray(notifications.id, ids),
      ),
    );
  return json(req, { ok: true });
});
