import { eq } from "drizzle-orm";
import { db } from "@/db";
import { announcementReads, announcements } from "@/db/schema";
import { ApiError, json } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const POST = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "view:announcements");
  const { id } = await ctx.params;
  const [ann] = await db.select().from(announcements).where(eq(announcements.id, id));
  if (!ann || ann.archivedAt) throw new ApiError("not_found", "Announcement not found.");
  await db
    .insert(announcementReads)
    .values({ announcementId: id, staffId: actor.account.id })
    .onConflictDoNothing();
  return json(req, { ok: true, announcementId: id });
});
