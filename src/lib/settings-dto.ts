import { DEFAULT_DATE_FORMAT, isDateFormat, type DateFormat } from "@/lib/dates";
import { ApiError, safeJsonObject } from "@/lib/http";

export const NOTIFICATION_SETTINGS = [
  "announcements",
  "evaluations",
  "training",
  "birthdays",
  "requests",
  "security",
] as const;
export type NotificationSetting = (typeof NOTIFICATION_SETTINGS)[number];

export type UserSettingsDto = {
  language: string;
  dateFormat: DateFormat;
  appearance: Record<string, unknown>;
  notifications: Record<NotificationSetting, boolean>;
  theme: "dark" | "light" | "system" | null;
  accentId: string | null;
  accentCustom: string | null;
  paletteId: string | null;
  paletteCustom: string | null;
  updatedAt: string;
};

export function settingsDto(raw: unknown, updatedAt: Date | string): UserSettingsDto {
  const value = record(raw, "Stored settings");
  const legacyAppearance = isRecord(value.appearance) ? value.appearance : {};
  const appearance = safeJsonObject(legacyAppearance, "appearance");
  const notificationsRaw = isRecord(value.notifications) ? value.notifications : {};
  const notifications = Object.fromEntries(
    NOTIFICATION_SETTINGS.map((key) => [
      key,
      typeof notificationsRaw[key] === "boolean" ? notificationsRaw[key] : true,
    ]),
  ) as Record<NotificationSetting, boolean>;

  const themeRaw = value.theme !== undefined ? value.theme : (legacyAppearance.theme ?? null);
  if (themeRaw !== null && themeRaw !== "dark" && themeRaw !== "light" && themeRaw !== "system") {
    throw new ApiError("service_unavailable", "Stored settings are invalid.");
  }
  const updatedAtDate = updatedAt instanceof Date ? updatedAt : new Date(updatedAt);
  if (!Number.isFinite(updatedAtDate.getTime())) {
    throw new ApiError("bad_gateway", "Saved account settings could not be loaded.");
  }
  const iso = updatedAtDate.toISOString();

  return {
    dateFormat: isDateFormat(value.dateFormat) ? value.dateFormat : DEFAULT_DATE_FORMAT,
    language: typeof value.language === "string" && value.language.trim() ? value.language : "en",
    appearance,
    notifications,
    theme: themeRaw,
    accentId: nullableString(value.accentId !== undefined ? value.accentId : legacyAppearance.accent, "accentId"),
    accentCustom: nullableString(value.accentCustom, "accentCustom"),
    paletteId: nullableString(value.paletteId, "paletteId"),
    paletteCustom: nullableString(value.paletteCustom, "paletteCustom"),
    updatedAt: iso,
  };
}

export function mergeSettings(currentRaw: unknown, patchRaw: unknown): Record<string, unknown> {
  const current = settingsDto(currentRaw, new Date());
  const patch = record(patchRaw, "Settings body");
  const allowed = new Set([
    "dateFormat",
    "language",
    "appearance",
    "notifications",
    "theme",
    "accentId",
    "accentCustom",
    "paletteId",
    "paletteCustom",
  ]);
  const unknown = Object.keys(patch).filter((key) => !allowed.has(key));
  if (unknown.length) throw new ApiError("bad_request", `Unsupported settings field: ${unknown[0]}.`);

  const next: Record<string, unknown> = {
    ...record(currentRaw, "Stored settings"),
    dateFormat: current.dateFormat,
    language: current.language,
    appearance: current.appearance,
    notifications: { ...current.notifications },
    theme: current.theme,
    accentId: current.accentId,
    accentCustom: current.accentCustom,
    paletteId: current.paletteId,
    paletteCustom: current.paletteCustom,
  };
  if (patch.dateFormat !== undefined) {
    if (!isDateFormat(patch.dateFormat)) throw new ApiError("bad_request", "Unsupported date format.");
    next.dateFormat = patch.dateFormat;
  }
  if (patch.language !== undefined) {
    if (typeof patch.language !== "string" || !patch.language.trim() || patch.language.length > 40) {
      throw new ApiError("bad_request", "`language` must be a non-empty string of at most 40 characters.");
    }
    next.language = patch.language.trim();
  }
  if (patch.appearance !== undefined) next.appearance = safeJsonObject(patch.appearance, "appearance");
  if (patch.notifications !== undefined) {
    const partial = record(patch.notifications, "notifications");
    const merged = { ...(next.notifications as Record<string, boolean>) };
    for (const [key, enabled] of Object.entries(partial)) {
      if (!(NOTIFICATION_SETTINGS as readonly string[]).includes(key)) {
        throw new ApiError("bad_request", `Unsupported notification setting: ${key}.`);
      }
      if (typeof enabled !== "boolean") {
        throw new ApiError("bad_request", `\`notifications.${key}\` must be a boolean.`);
      }
      merged[key] = enabled;
    }
    next.notifications = merged;
  }
  if (patch.theme !== undefined) {
    if (patch.theme !== null && patch.theme !== "dark" && patch.theme !== "light" && patch.theme !== "system") {
      throw new ApiError("bad_request", "`theme` must be dark, light, system, or null.");
    }
    next.theme = patch.theme;
  }
  for (const key of ["accentId", "accentCustom", "paletteId", "paletteCustom"] as const) {
    if (patch[key] !== undefined) next[key] = nullableString(patch[key], key);
  }
  return next;
}

function nullableString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > 200) {
    throw new ApiError("bad_request", `\`${field}\` must be a string or null (maximum 200 characters).`);
  }
  return value;
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError("bad_request", `\`${field}\` must be an object.`);
  }
  return value as Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
