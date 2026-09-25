import { asc, isNull } from "drizzle-orm";
import { db } from "@/db";
import { staffAccounts } from "@/db/schema";
import { json } from "@/lib/http";
import { route } from "@/lib/route";
import { publicStaff, requireActor, requirePermission } from "@/lib/auth";
import { assignableRanks, RANKS } from "@/lib/permissions";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:permissions");
  const rows = await db
    .select()
    .from(staffAccounts)
    .where(isNull(staffAccounts.archivedAt))
    .orderBy(asc(staffAccounts.staffCode));
  return json(req, {
    ranks: RANKS,
    assignableRanks: assignableRanks(actor.rank),
    staff: rows.map((r) => publicStaff(r)),
  });
});
