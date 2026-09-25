import {
  findMany,
  insertDoc,
  type AnnouncementDoc,
  type AnnouncementReadDoc,
} from "@/db";
import type { Filter } from "mongodb";
import { boolValue, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:announcements");
  const url = new URL(req.url);
  const includeArchived = url.searchParams.get("includeArchived") === "true";
  const canManage = actor.permissions.has("manage:announcements");

  const filter: Filter<AnnouncementDoc> = { archivedAt: null };
  if (!canManage) filter.status = "published";
  else if (!includeArchived) filter.status = { $ne: "archived" };

  const rows = await findMany<AnnouncementDoc>("announcements", filter, {
    sort: { pinned: -1, createdAt: -1 },
  });
  const reads = await findMany<AnnouncementReadDoc>("announcementReads", {
    staffId: actor.account.id,
    announcementId: { $in: rows.map((r) => r.id) },
  });
  const readAtById = new Map(reads.map((r) => [r.announcementId, r.readAt]));

  const items = rows.map((r) => ({ ...r, readAt: readAtById.get(r.id) ?? null }));
  return json(req, {
    items,
    unreadCount: items.filter((r) => !r.readAt && r.status === "published").length,
    nextCursor: null,
  });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:announcements");
  const body = await readJson(req);
  const status = enumValue(body, "status", ["draft", "published"] as const) ?? "published";
  const now = new Date();
  const row = await insertDoc<AnnouncementDoc>("announcements", {
    _id: newId("ann"),
    title: str(body, "title", { required: true, max: 200 })!,
    body: str(body, "body", { max: 10000 }) ?? "",
    status,
    pinned: boolValue(body, "pinned") ?? false,
    audience: str(body, "audience", { max: 40 }) ?? "all",
    publishedAt: status === "published" ? now : null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "announcements.created", severity: "moderate", entityId: row.id });
  return json(req, row, 201);
});
