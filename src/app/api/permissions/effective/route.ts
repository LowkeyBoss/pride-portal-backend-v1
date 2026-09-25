import { json } from "@/lib/http";
import { route } from "@/lib/route";
import { loadOverrides, requireActor, requirePermission } from "@/lib/auth";
import { computeEffectivePermissions, isRank } from "@/lib/permissions";
import { getStaffOrThrow } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  const staffId = new URL(req.url).searchParams.get("staffId");
  if (!staffId || staffId === actor.account.id) {
    return json(req, {
      staffId: actor.account.id,
      rank: actor.rank,
      permissions: [...actor.permissions].sort(),
      impersonating: actor.impersonating,
      impersonationMode: actor.impersonationMode,
    });
  }
  requirePermission(actor, "view:permissions");
  const target = await getStaffOrThrow(staffId);
  const rank = isRank(target.rank) ? target.rank : "junior_mod";
  const overrides = await loadOverrides(rank, target.id);
  return json(req, {
    staffId: target.id,
    rank,
    permissions: [...computeEffectivePermissions(rank, overrides)].sort(),
    overrides,
  });
});
