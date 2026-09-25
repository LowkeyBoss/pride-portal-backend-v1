import { eq } from "drizzle-orm";
import { db } from "@/db";
import { announcements } from "@/db/schema";
import { ApiError, boolValue, enumValue, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:announcements");
  const { id } = await ctx.params;
  const body = await readJson(req);
  const status = enumValue(body, "status", ["draft", "published", "archived"] as const);
  const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: actor.realAccount.id };
  const title = str(body, "title", { max: 200 });
  if (title) patch.title = title;
  const text = str(body, "body", { max: 10000 });
  if (text !== undefined) patch.body = text;
  const pinned = boolValue(body, "pinned");
  if (pinned !== undefined) patch.pinned = pinned;
  if (status) {
    patch.status = status;
    if (status === "published") patch.publishedAt = new Date();
  }
  const [row] = await db.update(announcements).set(patch).where(eq(announcements.id, id)).returning();
  if (!row) throw new ApiError("not_found", "Announcement not found.");
  await audit({ req, actor, action: "announcements.updated", severity: "moderate", entityId: id });
  return json(req, row);
});

export const DELETE = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "delete:announcements");
  const { id } = await ctx.params;
  const [row] = await db
    .update(announcements)
    .set({ archivedAt: new Date(), status: "archived", updatedBy: actor.realAccount.id })
    .where(eq(announcements.id, id))
    .returning();
  if (!row) throw new ApiError("not_found", "Announcement not found.");
  await audit({ req, actor, action: "announcements.deleted", severity: "high", entityId: id });
  return json(req, { ok: true });
});
