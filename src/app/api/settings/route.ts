import { updateById } from "@/db";
import { json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertCloudinaryUrl } from "@/lib/media";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Settings = {
  appearance?: { theme?: string; accent?: string; backgroundId?: string | null };
  language?: string;
  notifications?: Record<string, boolean>;
};

function normalise(raw: unknown): Settings {
  const value = (raw ?? {}) as Record<string, unknown>;
  const appearance = (value.appearance ?? {}) as Record<string, unknown>;
  const notifications = (value.notifications ?? {}) as Record<string, unknown>;
  return {
    appearance: {
      theme: typeof appearance.theme === "string" ? appearance.theme : "system",
      accent: typeof appearance.accent === "string" ? appearance.accent : "pride",
      backgroundId: typeof appearance.backgroundId === "string" ? appearance.backgroundId : null,
    },
    language: typeof value.language === "string" ? value.language : "en",
    notifications: Object.fromEntries(
      Object.entries(notifications).filter(([, v]) => typeof v === "boolean"),
    ) as Record<string, boolean>,
  };
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:settings");
  return json(req, {
    profile: {
      displayName: actor.account.displayName,
      pronouns: actor.account.pronouns,
      bio: actor.account.bio,
      timezone: actor.account.timezone,
      birthday: actor.account.birthday,
      avatarUrl: actor.account.avatarUrl,
      bannerUrl: actor.account.bannerUrl,
    },
    ...normalise(actor.account.settings),
  });
});

export const PUT = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor); // blocks read-only impersonation
  requirePermission(actor, "manage:own_profile");
  const body = await readJson(req);
  const settings = normalise(body);

  const profile = (body.profile ?? {}) as Record<string, unknown>;
  const patch: Record<string, unknown> = {
    settings,
    updatedAt: new Date(),
    updatedBy: actor.realAccount.id,
  };
  for (const key of ["displayName", "pronouns", "bio", "timezone"]) {
    const v = str(profile, key, { max: 1000 });
    if (v !== undefined) patch[key] = v;
  }
  // Avatar/banner URLs must be genuine Cloudinary assets.
  const avatarUrl = str(profile, "avatarUrl", { max: 700 });
  if (avatarUrl !== undefined) patch.avatarUrl = assertCloudinaryUrl(avatarUrl, "`avatarUrl`");
  const bannerUrl = str(profile, "bannerUrl", { max: 700 });
  if (bannerUrl !== undefined) patch.bannerUrl = assertCloudinaryUrl(bannerUrl, "`bannerUrl`");

  const row = await updateById("staffAccounts", actor.account.id, patch);
  await audit({ req, actor, action: "settings.updated", severity: "low", entityId: actor.account.id });
  return json(req, { ok: true, settings: normalise(row?.settings) });
});
