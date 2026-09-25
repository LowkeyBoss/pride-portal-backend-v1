import { eq } from "drizzle-orm";
import { db } from "@/db";
import { commendations } from "@/db/schema";
import { ApiError, json } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const DELETE = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const { id } = await ctx.params;
  const [existing] = await db.select().from(commendations).where(eq(commendations.id, id));
  if (!existing || existing.archivedAt) throw new ApiError("not_found", "Commendation not found.");
  if (existing.createdBy !== actor.realAccount.id) requirePermission(actor, "manage:commendations");

  await db
    .update(commendations)
    .set({ archivedAt: new Date() })
    .where(eq(commendations.id, id));
  await audit({ req, actor, action: "commendations.archived", severity: "moderate", entityId: id });
  return json(req, { ok: true });
});
