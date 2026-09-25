import { isNull } from "drizzle-orm";
import { db } from "@/db";
import { evaluationTemplates } from "@/db/schema";
import { json } from "@/lib/http";
import { route } from "@/lib/route";
import { requireActor, requirePermission } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:evaluations");
  const rows = await db
    .select()
    .from(evaluationTemplates)
    .where(isNull(evaluationTemplates.archivedAt));
  return json(req, { items: rows, nextCursor: null });
});
