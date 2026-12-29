import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/http";
import { mergeSettings, NOTIFICATION_SETTINGS, settingsDto } from "@/lib/settings-dto";

const now = "2026-10-01T12:00:00.000Z";

describe("settingsDto", () => {
  it("returns the flat contract shape with all six notification booleans", () => {
    const dto = settingsDto({ language: "es", appearance: { blur: 8 }, notifications: { security: false } }, now);
    expect(dto).toEqual({
      dateFormat: "MM-DD-YYYY",
      language: "es",
      appearance: { blur: 8 },
      notifications: {
        announcements: true,
        evaluations: true,
        training: true,
        birthdays: true,
        requests: true,
        security: false,
      },
      theme: null,
      accentId: null,
      accentCustom: null,
      paletteId: null,
      paletteCustom: null,
      updatedAt: now,
    });
    expect(Object.keys(dto)).toEqual([
      "dateFormat", "language", "appearance", "notifications", "theme", "accentId",
      "accentCustom", "paletteId", "paletteCustom", "updatedAt",
    ]);
  });

  it("reads legacy appearance theme/accent but respects explicit null resets", () => {
    expect(settingsDto({ appearance: { theme: "system", accent: "violet" } }, now)).toMatchObject({
      theme: "system",
      accentId: "violet",
    });
    expect(settingsDto({
      theme: null,
      accentId: null,
      appearance: { theme: "system", accent: "violet" },
    }, now)).toMatchObject({ theme: null, accentId: null });
  });

  it("rejects invalid stored settings and timestamps", () => {
    expect(() => settingsDto({ theme: "neon" }, now)).toThrow(ApiError);
    try {
      settingsDto({}, "not a date");
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ code: "bad_gateway", status: 502 });
    }
  });
});

describe("mergeSettings", () => {
  it("applies partial updates without discarding omitted contract fields", () => {
    const current = {
      language: "es",
      appearance: { blur: 8, density: "compact" },
      theme: "dark",
      accentId: "violet",
      notifications: { announcements: false, requests: true },
    };
    const next = mergeSettings(current, { appearance: { blur: 2 }, language: "fr" });
    expect(next).toMatchObject({
      language: "fr",
      appearance: { blur: 2 },
      theme: "dark",
      accentId: "violet",
      notifications: {
        announcements: false,
        evaluations: true,
        training: true,
        birthdays: true,
        requests: true,
        security: true,
      },
    });
  });

  it("accepts a reset to explicit nulls and partial notification toggles", () => {
    const next = mergeSettings({ theme: "dark", accentId: "violet" }, {
      theme: null,
      accentId: null,
      accentCustom: null,
      paletteId: null,
      paletteCustom: null,
      notifications: { security: false },
    });
    expect(next).toMatchObject({
      theme: null,
      accentId: null,
      accentCustom: null,
      paletteId: null,
      paletteCustom: null,
      notifications: { security: false },
    });
    expect(Object.keys(next.notifications as object).sort()).toEqual([...NOTIFICATION_SETTINGS].sort());
  });

  it("rejects unknown fields and non-boolean notification settings", () => {
    expect(() => mergeSettings({}, { profile: { displayName: "Not a setting" } })).toThrow(ApiError);
    expect(() => mergeSettings({}, { notifications: { security: "false" } })).toThrow(ApiError);
    expect(() => mergeSettings({}, { notifications: { madeUp: true } })).toThrow(ApiError);
  });
});
