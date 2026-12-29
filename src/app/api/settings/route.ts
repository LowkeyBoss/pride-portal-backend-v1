import { updateById } from "@/db";
import { ApiError, json, readJson } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";
import { mergeSettings, settingsDto } from "@/lib/settings-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:settings");
  const raw = actor.account.settings ?? {};
  try {
    const updatedAt = (raw as Record<string, unknown>).updatedAt;
    const timestamp = updatedAt instanceof Date || typeof updatedAt === "string"
      ? updatedAt
      : actor.account.updatedAt;
    return json(req, settingsDto(raw, timestamp));
  } catch {
    throw new ApiError("bad_gateway", "Saved account settings could not be loaded.");
  }
});

export const PUT = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:own_profile");

  const body = await readJson(req);
  const settings = mergeSettings(actor.account.settings ?? {}, body);
  const updatedAt = new Date();
  settings.updatedAt = updatedAt.toISOString();
  const row = await updateById("staffAccounts", actor.account.id, {
    ...Object.fromEntries([...Object.keys(body), "updatedAt"].map(key => [`settings.${key}`, settings[key]])),
    updatedAt,
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "Staff account not found.");

  await audit({ req, actor, action: "settings.updated", severity: "low", entityId: actor.account.id });
  return json(req, { ok: true });
});
