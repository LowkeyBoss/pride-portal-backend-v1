import { wireFields } from "@/lib/application-wire";
import { findMany, type AuditLogDoc } from "@/db";
import type { Filter } from "mongodb";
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

  const filter: Filter<AuditLogDoc> = {};
  if (action) filter.action = action;
  // Filter before pagination; protected audit events cannot be enumerated by
  // changing filters. An audit viewer without sensitive access sees summaries.
  const sensitive = actor.permissions.has("view:audit_sensitive");
  if (actor.rank !== "owner" || actor.impersonating) {
    filter.$and = [{ action: { $not: /^(?:permissions\.|staff\.remove$|applications\.(?:privacy_|history_))/ } }];
  }
  if (!actor.permissions.has("view:application_submissions")) {
    (filter.$and ??= []).push({ entityType: { $ne: "application_submission" } }, {action: {$not: /^applications\.(?:public_submission|submission_|privacy_|history_)/}});
  }
  if (severity) filter.severity = severity;
  if (actorId) filter.actorId = actorId;
  if (cursor) {
    filter.$or = [
      { createdAt: { $lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
    ];
  }

  const rows = await findMany<AuditLogDoc>("auditLogs", filter, {
    sort: { createdAt: -1, _id: -1 },
    limit: limit + 1,
  });

  const page = rows.slice(0, limit);
  return json(req, {
    items: page.map(r => ({ id: r.id, action: r.action, severity: r.severity, createdAt: r.createdAt,
      actorId: r.actorId, ...(sensitive ? { entityType: r.entityType, entityId: r.entityId,
        metadata: r.action.startsWith("applications.") ? wireFields(r.metadata, ["from","to","linkChanged","applicationId"]) : r.metadata, impersonatedId: r.impersonatedId } : {}), ip: showIp && !r.action.startsWith("applications.") ? r.ip : null })),
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(new Date(page[page.length - 1].createdAt), page[page.length - 1].id)
        : null,
  });
});
