import { updateById } from "@/db";
import { ApiError, json, nullableStr, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertStaffExists, audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:teams");
  const { id } = await ctx.params;
  const body = await readJson(req);
  const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: actor.realAccount.id };
  for (const key of ["name", "description", "color"]) {
    const v = str(body, key, { max: 1000 });
    if (v !== undefined) patch[key] = v;
  }
  // The lead must be a real staff member; `null` clears the lead.
  const leadId = nullableStr(body, "leadId", 100);
  if (leadId !== undefined) {
    if (leadId) await assertStaffExists(leadId);
    patch.leadId = leadId;
  }
  const row = await updateById("teams", id, patch);
  if (!row) throw new ApiError("not_found", "Team not found.");
  await audit({ req, actor, action: "teams.updated", severity: "high", entityId: id });
  return json(req, row);
});

export const DELETE = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:teams");
  const { id } = await ctx.params;
  const row = await updateById("teams", id, {
    archivedAt: new Date(),
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "Team not found.");
  await audit({ req, actor, action: "teams.archived", severity: "high", entityId: id });
  return json(req, { ok: true });
});
