import { describe, expect, it } from "vitest";
import {
  BASELINE_PERMISSIONS,
  assignableRanks,
  canActOn,
  computeEffectivePermissions,
  isKnownPermission,
  isRank,
  OWNER_ONLY,
  PERMISSION_CATALOG,
  RANKS,
  RANK_ORDER,
} from "@/lib/permissions";

describe("permission catalog", () => {
  it("has unique keys", () => {
    expect(new Set(PERMISSION_CATALOG).size).toBe(PERMISSION_CATALOG.length);
  });

  it("recognizes known and unknown keys", () => {
    expect(isKnownPermission("view:staff")).toBe(true);
    expect(isKnownPermission("nonsense:everything")).toBe(false);
  });

  it("validates ranks", () => {
    expect(isRank("owner")).toBe(true);
    expect(isRank("superadmin")).toBe(false);
  });

  it("preserves the exact five-rank hierarchy and Owner-only delegation ceiling", () => {
    expect(RANKS).toEqual(["junior_mod", "moderator", "senior_mod", "admin", "owner"]);
    expect(RANKS.map((rank) => RANK_ORDER[rank])).toEqual([1, 2, 3, 4, 5]);
    for (const rank of RANKS) {
      expect(assignableRanks(rank)).not.toContain("owner");
    }
    expect(assignableRanks("owner")).toEqual(["junior_mod", "moderator", "senior_mod", "admin"]);
  });
});

describe("computeEffectivePermissions", () => {
  it("grants owners the full catalog regardless of overrides", () => {
    const perms = computeEffectivePermissions("owner", [
      { scope: "user", permission: "view:staff", effect: "deny" },
    ]);
    expect(perms.size).toBe(PERMISSION_CATALOG.length);
  });

  it("starts from the exported rank baseline, including every frontend alias", () => {
    for (const rank of ["junior_mod", "moderator", "senior_mod", "admin", "owner"] as const) {
      const perms = computeEffectivePermissions(rank, []);
      expect([...perms].sort(), rank).toEqual([...BASELINE_PERMISSIONS[rank]].sort());
    }
  });

  it("individual grant wins over ordinary rank denial", () => {
    const perms = computeEffectivePermissions("moderator", [
      { scope: "user", permission: "view:staff", effect: "allow" },
      { scope: "rank", permission: "view:staff", effect: "deny" },
    ]);
    expect(perms.has("view:staff")).toBe(true);
  });

  it("user allow can grant non-owner-only permissions beyond baseline", () => {
    const perms = computeEffectivePermissions("junior_mod", [
      { scope: "user", permission: "create:announcements", effect: "allow" },
    ]);
    expect(perms.has("create:announcements")).toBe(true);
  });

  it("never delegates owner-only permissions via overrides", () => {
    for (const p of OWNER_ONLY) {
      const perms = computeEffectivePermissions("admin", [
        { scope: "user", permission: p, effect: "allow" },
      ]);
      expect(perms.has(p)).toBe(false);
    }
  });

  it("ignores unknown permission keys (fail closed)", () => {
    const perms = computeEffectivePermissions("admin", [
      { scope: "user", permission: "hack:all", effect: "allow" },
    ]);
    expect(perms.has("hack:all")).toBe(false);
  });
});

describe("rank hierarchy", () => {
  it("owner can act on everyone except owners", () => {
    expect(canActOn("owner", "admin")).toBe(true);
    expect(canActOn("owner", "owner")).toBe(false);
  });

  it("requires strictly greater rank otherwise", () => {
    expect(canActOn("admin", "senior_mod")).toBe(true);
    expect(canActOn("admin", "admin")).toBe(false);
    expect(canActOn("moderator", "admin")).toBe(false);
  });

  it("assignable ranks are strictly below the actor", () => {
    expect(assignableRanks("owner")).toEqual(["junior_mod", "moderator", "senior_mod", "admin"]);
    expect(assignableRanks("admin")).toEqual(["junior_mod", "moderator", "senior_mod"]);
    expect(assignableRanks("junior_mod")).toEqual([]);
  });
});
