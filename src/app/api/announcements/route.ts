import { and, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { announcementReads, announcements } from "@/db/schema";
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

  const rows = await db
    .select({
      announcement: announcements,
      readAt: announcementReads.readAt,
    })
    .from(announcements)
    .leftJoin(
      announcementReads,
      and(
        eq(announcementReads.announcementId, announcements.id),
        eq(announcementReads.staffId, actor.account.id),
      ),
    )
    .where(
      and(
        isNull(announcements.archivedAt),
        canManage ? sql`true` : eq(announcements.status, "published"),
        includeArchived ? sql`true` : ne(announcements.status, "archived"),
      ),
    )
    .orderBy(desc(announcements.pinned), desc(announcements.createdAt));

  return json(req, {
    items: rows.map((r) => ({ ...r.announcement, readAt: r.readAt ?? null })),
    unreadCount: rows.filter((r) => !r.readAt && r.announcement.status === "published").length,
    nextCursor: null,
  });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:announcements");
  const body = await readJson(req);
  const status = enumValue(body, "status", ["draft", "published"] as const) ?? "published";
  const [row] = await db
    .insert(announcements)
    .values({
      id: newId("ann"),
      title: str(body, "title", { required: true, max: 200 })!,
      body: str(body, "body", { max: 10000 }) ?? "",
      status,
      pinned: boolValue(body, "pinned") ?? false,
      audience: str(body, "audience", { max: 40 }) ?? "all",
      publishedAt: status === "published" ? new Date() : null,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();
  await audit({ req, actor, action: "announcements.created", severity: "moderate", entityId: row.id });
  return json(req, row, 201);
});
