import { updateById } from "@/db";
import { ApiError, json, readJson } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:settings");
  if (actor.impersonating || actor.invalidImpersonation) return json(req, {showHistory:false, editable:false});
  const privacy = readApplicationPrivacy(actor.account.settings);
  return json(req, {
    showHistory: privacy.showHistory,
    editable: canEdit(actor),
  });
});

export const PUT = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  if (actor.impersonating || actor.invalidImpersonation) throw new ApiError("forbidden", "Privacy preferences require your own session.");
  requirePermission(actor, "manage:application_privacy");
  const body = await readJson<Record<string, unknown>>(req);
  const unknown = Object.keys(body).find((key) => key !== "showHistory");
  if (unknown) throw new ApiError("bad_request", `Unsupported application privacy field: ${unknown}.`);
  if (typeof body.showHistory !== "boolean") {
    throw new ApiError("bad_request", "`showHistory` must be a boolean.");
  }
  const row = await updateById("staffAccounts", actor.account.id, {
    "settings.applicationPrivacy.showHistory": body.showHistory,
    updatedAt: new Date(),
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "Staff account not found.");
  await audit({ req, actor, action: "applications.privacy_updated", severity: "high", entityId: actor.account.id });
  return json(req, { ok: true, showHistory: body.showHistory, editable: true });
});

function readApplicationPrivacy(settings: Record<string, unknown>): { showHistory: boolean } {
  const raw = settings.applicationPrivacy;
  if (raw === undefined) return { showHistory: false };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ApiError("bad_gateway", "Saved application privacy could not be loaded.");
  }
  const showHistory = (raw as Record<string, unknown>).showHistory;
  if (showHistory === undefined) return { showHistory: false };
  if (typeof showHistory !== "boolean") {
    throw new ApiError("bad_gateway", "Saved application privacy could not be loaded.");
  }
  return { showHistory };
}

function canEdit(actor: Awaited<ReturnType<typeof requireActor>>): boolean {
  return actor.permissions.has("manage:application_privacy") ||
    (actor.rank === "owner" && !actor.impersonating && !actor.invalidImpersonation);
}
