import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureIndexes } from "@/db/mongo";

const state = globalThis as typeof globalThis & { __prideMongoIndexesPromise?: Promise<void> };

function fakeDb(failOn?: string) {
  const calls = new Map<string, unknown[]>();
  const collectionCalls = new Map<string, number>();
  const db = {
    collection(name: string) {
      collectionCalls.set(name, (collectionCalls.get(name) ?? 0) + 1);
      return {
        async createIndexes(definitions: unknown[]) {
          calls.set(name, definitions);
          if (name === failOn) {
            throw Object.assign(new Error("driver detail must not reach the response or log"), { code: 13 });
          }
          return definitions.map((_, index) => `index_${index}`);
        },
      };
    },
  } as unknown as Parameters<typeof ensureIndexes>[0];
  return { db, calls, collectionCalls };
}

beforeEach(() => {
  state.__prideMongoIndexesPromise = undefined;
});

afterEach(() => {
  state.__prideMongoIndexesPromise = undefined;
  vi.restoreAllMocks();
});

describe("MongoDB index initialization", () => {
  it("creates the active-owner uniqueness guard and caches successful initialization", async () => {
    const { db, calls, collectionCalls } = fakeDb();

    await ensureIndexes(db);
    await ensureIndexes(db);

    expect([...collectionCalls.values()].every((count) => count === 1)).toBe(true);
    const staffIndexes = calls.get("staffAccounts") as Array<Record<string, unknown>>;
    const ownerIndex = staffIndexes.find((index) => index.name === "active_owner_uq");
    expect(ownerIndex).toMatchObject({
      key: { rank: 1, archivedAt: 1 },
      unique: true,
      partialFilterExpression: { rank: "owner", archivedAt: null },
    });
    expect(calls.size).toBeGreaterThan(1);
  });

  it("fails closed when any collection's index build fails without leaking driver details", async () => {
    const { db } = fakeDb("staffAccounts");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(ensureIndexes(db)).rejects.toMatchObject({
      code: "service_unavailable",
      message: "Database indexes are not ready.",
    });

    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).not.toContain("driver detail");
    expect(String(log.mock.calls[0]?.[0])).toContain('"category":"index_build_failed"');
  });
});
