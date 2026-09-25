import { findMany, type StaffAccountDoc } from "@/db";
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
  const rows = await findMany<StaffAccountDoc>(
    "staffAccounts",
    { archivedAt: null },
    { sort: { staffCode: 1 } },
  );
  return json(req, {
    ranks: RANKS,
    assignableRanks: assignableRanks(actor.rank),
    staff: rows.map((r) => publicStaff(r)),
  });
});
