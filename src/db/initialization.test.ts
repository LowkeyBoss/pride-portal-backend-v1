import { describe, expect, it } from "vitest";
import type { Db, Document } from "mongodb";
import { planInitialization, reconcileIndexes } from "@/db/initialization";
import { INDEX_DEFINITIONS, type IndexDef } from "@/db/mongo";
import type { BootstrapTarget } from "@/lib/bootstrap-types";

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

const target: BootstrapTarget = {
  database: "disposable-test",
  hostname: "127.0.0.1",
  host: "127.0.0.1",
  protocol: "mongodb:",
  local: true,
  fingerprint: "disposable-target",
};

type FakeOptions = {
  names?: string[];
  counts?: Record<string, number>;
  indexes?: Record<string, Document[]>;
  owners?: Document[];
  hello?: Document;
};

/** A read-only Db double; any attempted schema write fails the test. */
function fakeDatabase(options: FakeOptions = {}) {
  const names = options.names ?? [];
  const writes: string[] = [];
  const write = (operation: string): never => {
    writes.push(operation);
    throw new Error(`Unexpected write: ${operation}`);
  };
  const db = {
    command: async () => options.hello ?? { setName: "rs0", isWritablePrimary: true },
    listCollections: () => ({
      toArray: async () => names.map((name) => ({ name })),
    }),
    createCollection: async (name: string) => write(`createCollection:${name}`),
    collection: (name: string) => ({
      countDocuments: async () => options.counts?.[name] ?? 0,
      listIndexes: () => ({
        toArray: async () => options.indexes?.[name] ?? [],
      }),
      find: () => ({
        toArray: async () => name === "staffAccounts" ? options.owners ?? [] : [],
      }),
      createIndexes: async () => write(`createIndexes:${name}`),
    }),
  } as unknown as Db;
  return { db, writes };
}

describe("read-only database inventory", () => {
  it("preserves only the exact test collection and never attempts a write", async () => {
    const { db, writes } = fakeDatabase({
      names: ["test"],
      counts: { test: 2 },
      indexes: { test: [{ name: "preserved_idx", key: { value: 1 } }] },
    });
    const result = await planInitialization(db, target);
    expect(result.preservedCollections).toEqual(["test"]);
    expect(result.documentCounts.test).toBe(2);
    expect(result.unexpectedCollections).toEqual([]);
    expect(result.indexes.preserved).toEqual([
      expect.objectContaining({ collection: "test", name: "preserved_idx", kind: "preserved" }),
    ]);
    expect(writes).toEqual([]);
  });

  it("blocks unexpected collections but does not broadly ignore them", async () => {
    const { db } = fakeDatabase({
      names: ["test", "unexpected_fixture"],
      counts: { test: 1, unexpected_fixture: 1 },
    });
    const result = await planInitialization(db, target);
    expect(result.unexpectedCollections).toEqual([
      { name: "unexpected_fixture", documentCount: 1 },
    ]);
    expect(result.blockingReasons).toEqual(expect.arrayContaining([
      "unexpected_collections",
      "unexpected_data",
    ]));
    expect(result.canInitialize).toBe(false);
  });

  it("reports standalone transaction status as a blocking condition", async () => {
    const { db } = fakeDatabase({ hello: { ok: 1 } });
    const result = await planInitialization(db, target);
    expect(result.transactionSupport).toEqual({ supported: false, status: "standalone" });
    expect(result.blockingReasons).toContain("transactions_unsupported");
    expect(result.canInitialize).toBe(false);
  });

  it("keeps schema verification stable across Owner changes while blocking a new Owner", async () => {
    const empty = fakeDatabase({ names: ["staffAccounts"], owners: [] });
    const existing = fakeDatabase({
      names: ["staffAccounts"],
      owners: [{ _id: "owner_1", username: "existing", status: "active", archivedAt: null }],
    });
    const a = await planInitialization(empty.db, target);
    const b = await planInitialization(existing.db, target);
    expect(a.schemaDigest).toBe(b.schemaDigest);
    expect(a.planDigest).not.toBe(b.planDigest);
    expect(a.canInitialize).toBe(true);
    expect(b.canInitialize).toBe(true);
    expect(b.canCreateOwner).toBe(false);
    expect(b.ownerBlockingReasons).toContain("owner_accounts_present");
    expect(b.schemaBlockingReasons).not.toContain("owner_accounts_present");
  });

  it("keeps the plan digest stable when index listing order changes", async () => {
    const definitions = INDEX_DEFINITIONS.filter((def) => def.collection === "staffAccounts").slice(0, 2);
    const rows: Document[] = definitions.map((def) => ({
      name: def.options?.name,
      key: def.spec,
      ...(def.options ?? {}),
    }));
    const first = fakeDatabase({ names: ["staffAccounts"], indexes: { staffAccounts: rows } });
    const second = fakeDatabase({ names: ["staffAccounts"], indexes: { staffAccounts: [...rows].reverse() } });
    const a = await planInitialization(first.db, target);
    const b = await planInitialization(second.db, target);
    expect(a.planDigest).toBe(b.planDigest);
  });
});
