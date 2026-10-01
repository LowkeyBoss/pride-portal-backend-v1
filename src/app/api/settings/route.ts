import { updateById } from "@/db";
import { ApiError, assertBirthday, json, nullableStr, readJson, str } from "@/lib/http";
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

/** Stored settings -> response shape with defaults. Never throws. */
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

function plainObject(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError("bad_request", `\`${field}\` must be an object.`);
  }
  return value as Record<string, unknown>;
}

function boundedString(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new ApiError("bad_request", `\`${field}\` must be a string.`);
  const v = value.trim();
  if (!v || v.length > max) {
    throw new ApiError("bad_request", `\`${field}\` must be 1-${max} characters.`);
  }
  return v;
}

/**
 * Merge a PUT body into the stored settings. A section that is ABSENT from the
 * body keeps its stored value — saving only `profile` (or only `appearance`)
 * must never silently reset everything else to defaults.
 */
function mergeSettings(stored: unknown, body: Record<string, unknown>): Settings {
  const current = normalise(stored);
  const next: Settings = {
    appearance: { ...current.appearance },
    language: current.language,
    notifications: { ...current.notifications },
  };

  if (body.appearance !== undefined) {
    const a = plainObject(body.appearance, "appearance");
    if (a.theme !== undefined) next.appearance!.theme = boundedString(a.theme, "appearance.theme", 40);
    if (a.accent !== undefined) next.appearance!.accent = boundedString(a.accent, "appearance.accent", 40);
    if (a.backgroundId !== undefined) {
      next.appearance!.backgroundId =
        a.backgroundId === null ? null : boundedString(a.backgroundId, "appearance.backgroundId", 100);
    }
  }
  if (body.language !== undefined) next.language = boundedString(body.language, "language", 20);
  if (body.notifications !== undefined) {
    const n = plainObject(body.notifications, "notifications");
    for (const [key, v] of Object.entries(n)) {
      if (typeof v !== "boolean") {
        throw new ApiError("bad_request", `\`notifications.${key}\` must be a boolean.`);
      }
      if (key.length > 60) throw new ApiError("bad_request", "Notification keys are limited to 60 characters.");
      next.notifications![key] = v;
    }
    if (Object.keys(next.notifications!).length > 50) {
      throw new ApiError("bad_request", "Too many notification preferences (max 50).");
    }
  }
  return next;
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
  const settings = mergeSettings(actor.account.settings, body);

  const profile = body.profile === undefined ? {} : plainObject(body.profile, "profile");
  const patch: Record<string, unknown> = {
    settings,
    updatedAt: new Date(),
    updatedBy: actor.realAccount.id,
  };
  const displayName = str(profile, "displayName", { max: 80 });
  if (displayName) patch.displayName = displayName;
  // Optional profile text can be CLEARED by sending null (or "").
  for (const [key, max] of [["pronouns", 40], ["bio", 1000], ["timezone", 60]] as const) {
    const v = nullableStr(profile, key, max);
    if (v !== undefined) patch[key] = v;
  }
  const birthday = nullableStr(profile, "birthday", 5);
  if (birthday !== undefined) patch.birthday = birthday === null ? null : assertBirthday(birthday, "profile.birthday");
  // Avatar/banner URLs must be genuine Cloudinary assets.
  const avatarUrl = nullableStr(profile, "avatarUrl", 700);
  if (avatarUrl !== undefined) {
    patch.avatarUrl = avatarUrl === null ? null : assertCloudinaryUrl(avatarUrl, "`avatarUrl`");
  }
  const bannerUrl = nullableStr(profile, "bannerUrl", 700);
  if (bannerUrl !== undefined) {
    patch.bannerUrl = bannerUrl === null ? null : assertCloudinaryUrl(bannerUrl, "`bannerUrl`");
  }

  const row = await updateById("staffAccounts", actor.account.id, patch);
  if (!row) throw new ApiError("not_found", "Staff account not found.");
  await audit({ req, actor, action: "settings.updated", severity: "low", entityId: actor.account.id });
  return json(req, { ok: true, settings: normalise(row.settings) });
});
