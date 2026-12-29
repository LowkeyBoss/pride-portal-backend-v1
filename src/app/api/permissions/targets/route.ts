import { findMany, type StaffAccountDoc } from "@/db";
import { json } from "@/lib/http";
import { route } from "@/lib/route";
import { publicStaff, requireActor, requireOwner, requirePermission } from "@/lib/auth";
import { assignableRanks, canActOn, isRank, RANKS } from "@/lib/permissions";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requireOwner(actor);
  requirePermission(actor, "view:permissions");
  const rows = await findMany<StaffAccountDoc>(
    "staffAccounts",
    { archivedAt: null },
    { sort: { staffCode: 1 } },
  );
  const accounts = rows
    .filter((row) => isRank(row.rank) && canActOn(actor.rank, row.rank))
    .map((row) => ({
      id: row.id,
      modId: row.staffCode,
      displayName: row.displayName,
      role: row.rank,
    }));
  return json(req, {
    accounts,
    ranks: RANKS,
    assignableRanks: assignableRanks(actor.rank),
    // Kept for older internal callers; the public picker uses `accounts`.
    staff: rows
      .filter((row) => isRank(row.rank) && canActOn(actor.rank, row.rank))
      .map((row) => publicStaff(row)),
  });
});
