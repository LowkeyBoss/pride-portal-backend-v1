import { describe, expect, it } from "vitest";
import { reconcileIndexes } from "@/db/initialization";
import type { IndexDef } from "@/db/mongo";

const expected: IndexDef[] = [
  { collection: "staffAccounts", spec: { username: 1 }, options: { unique: true, name: "username_uq" } },
  { collection: "staffAccounts", spec: { rank: 1 }, options: { name: "rank_idx" } },
  { collection: "documents", spec: { slug: 1 }, options: { unique: true, name: "slug_uq" } },
];

describe("read-only index reconciliation", () => {
  it("distinguishes exact, missing, conflicting, and unexpected indexes", () => {
    const actual = new Map<string, Record<string, unknown>[]>([
      ["staffAccounts", [
        { _id: "_id_", name: "_id_", key: { _id: 1 }, v: 2 },
        { name: "username_uq", key: { username: 1 }, unique: true, v: 2 },
        { name: "rank_idx", key: { rank: 1 }, unique: true, v: 2 },
        { name: "legacy_idx", key: { legacy: 1 }, v: 2 },
      ]],
      ["documents", [{ name: "_id_", key: { _id: 1 }, v: 2 }]],
    ]);
    const result = reconcileIndexes(expected, actual);
    expect(result.matched).toBe(1);
    expect(result.missing.map((issue) => issue.name)).toEqual(["slug_uq"]);
    expect(result.conflicting.map((issue) => issue.name)).toEqual(["rank_idx"]);
    expect(result.unexpected.map((issue) => issue.name)).toEqual(["legacy_idx"]);
    expect(result.actualCount).toBe(5);
  });

  it("does not treat a same-key index with a different name as an exact match", () => {
    const actual = new Map<string, Record<string, unknown>[]>([
      ["staffAccounts", [{ name: "old_username_idx", key: { username: 1 }, unique: true }]],
    ]);
    const result = reconcileIndexes(expected.slice(0, 1), actual);
    expect(result.conflicting).toHaveLength(1);
    expect(result.missing).toHaveLength(0);
    expect(result.unexpected).toHaveLength(0);
  });
});
