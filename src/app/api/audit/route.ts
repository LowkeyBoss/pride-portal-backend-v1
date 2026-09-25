import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { clampLimit, decodeCursor, encodeCursor, json } from "@/lib/http";
import { route } from "@/lib/route";
import { requireActor, requirePermission } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Audit logs are append-only; there is intentionally no write/delete API. */
export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:audit");
  const url = new URL(req.url);
  const limit = clampLimit(url.searchParams.get("limit"));
  const cursor = decodeCursor(url.searchParams.get("cursor"));
  const action = url.searchParams.get("action");
  const severity = url.searchParams.get("severity");
  const actorId = url.searchParams.get("actorId");
  const showIp = actor.permissions.has("view:ip_details");

  const rows = await db
    .select()
    .from(auditLogs)
    .where(
      and(
        action ? eq(auditLogs.action, action) : sql`true`,
        severity ? eq(auditLogs.severity, severity) : sql`true`,
        actorId ? eq(auditLogs.actorId, actorId) : sql`true`,
        cursor
          ? or(
              lt(auditLogs.createdAt, cursor.createdAt),
              and(eq(auditLogs.createdAt, cursor.createdAt), lt(auditLogs.id, cursor.id)),
            )
          : sql`true`,
      ),
    )
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  return json(req, {
    items: page.map((r) => ({ ...r, ip: showIp ? r.ip : null })),
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(page[page.length - 1].createdAt, page[page.length - 1].id)
        : null,
  });
});
