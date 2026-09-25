import { eq } from "drizzle-orm";
import { db } from "@/db";
import { documents } from "@/db/schema";
import { ApiError, json, readJson } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:document_order");
  const body = await readJson(req);
  const order = body.order;
  if (!Array.isArray(order)) throw new ApiError("bad_request", "`order` must be an array of ids.");
  if (order.length > 500) throw new ApiError("bad_request", "Too many documents in one request.");

  await db.transaction(async (tx) => {
    for (let i = 0; i < order.length; i++) {
      const id = String(order[i]);
      await tx
        .update(documents)
        .set({ orderIndex: i, updatedAt: new Date(), updatedBy: actor.realAccount.id })
        .where(eq(documents.id, id));
    }
  });
  await audit({ req, actor, action: "documents.reordered", severity: "low", metadata: { count: order.length } });
  return json(req, { ok: true });
});
