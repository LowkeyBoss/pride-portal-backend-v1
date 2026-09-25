import {
  edgeId,
  findById,
  insertDoc,
  isDupKeyError,
  type AnnouncementDoc,
  type AnnouncementReadDoc,
} from "@/db";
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
  const ann = await findById<AnnouncementDoc>("announcements", id);
  if (!ann || ann.archivedAt) throw new ApiError("not_found", "Announcement not found.");
  try {
    await insertDoc<AnnouncementReadDoc>("announcementReads", {
      _id: edgeId(id, actor.account.id),
      announcementId: id,
      staffId: actor.account.id,
      readAt: new Date(),
    });
  } catch (err) {
    if (!isDupKeyError(err)) throw err; // already read — idempotent success
  }
  return json(req, { ok: true, announcementId: id });
});
