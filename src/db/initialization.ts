/**
 * Read-only initialization planner and catalog reconciliation.
 *
 * This module deliberately uses only read operations. It must never call
 * getDb(), ensureIndexes(), createCollection(), or any write helper: the normal
 * data-access entrypoint initializes indexes as a side effect, which would make
 * a planning request unsafe.
 */
import { createHash } from "node:crypto";
import type { Db, Document } from "mongodb";
import { ApiError } from "@/lib/errors";
import type { BootstrapTarget } from "@/lib/bootstrap-types";
import { BOOTSTRAP_INTERNAL_COLLECTIONS } from "@/lib/bootstrap-types";
import { APPLICATION_COLLECTION_NAMES } from "./collections";
import {
  getTransactionSupport,
  INDEX_DEFINITIONS,
  type IndexDef,
  type TransactionSupport,
} from "./mongo";

/** The sole non-application collection that bootstrap must preserve. */
export const PRESERVED_COLLECTION_NAMES = ["test"] as const;
const PRESERVED = new Set<string>(PRESERVED_COLLECTION_NAMES);

export type IndexSummary = {
  name: string;
  key: Record<string, unknown>;
  [option: string]: unknown;
};

export type IndexIssue = {
  collection: string;
  name: string;
  kind: "existing" | "missing" | "conflicting" | "unexpected" | "preserved";
  reason: string;
  expected?: IndexSummary;
  actual?: IndexSummary;
};

export type OwnerSummary = {
  id: string;
  username: string;
  status: string;
  archived: boolean;
  mustChangePassword: boolean;
};

export type InitializationPlan = {
  readOnly: true;
  target: { database: string };
  generatedAt: string;
  catalogDigest: string;
  planDigest: string;
  /** Schema-only digest; Owner and ordinary document changes do not alter it. */
  schemaDigest: string;
  expectedCollections: string[];
  /** All non-system, non-internal collections, including preserved `test`. */
  actualCollections: string[];
  /** Only the explicitly preserved collection(s), never a broad ignore list. */
  preservedCollections: string[];
  internalCollections: string[];
  internalDocumentCounts: Record<string, number>;
  missingCollections: string[];
  unexpectedCollections: { name: string; documentCount: number }[];
  documentCounts: Record<string, number>;
  transactionSupport: TransactionSupport;
  indexes: {
    expectedCount: number;
    actualCount: number;
    matched: number;
    /** Expected catalog indexes whose definitions exactly match. */
    existing: IndexIssue[];
    missing: IndexIssue[];
    conflicting: IndexIssue[];
    unexpected: IndexIssue[];
    /** Metadata only for the preserved collection; never reconciliation input. */
    preserved: IndexIssue[];
  };
  owners: {
    /** Legacy field: all non-archived Owner records. */
    activeCount: number;
    activeStatusCount: number;
    inactiveCount: number;
    archivedCount: number;
    totalCount: number;
    accounts: OwnerSummary[];
  };
  actions: string[];
  /** Schema safety, independent of whether an Owner already exists. */
  schemaBlockingReasons: string[];
  /** All conditions that block a new Owner, including schema drift. */
  ownerBlockingReasons: string[];
  blockingReasons: string[];
  canInitialize: boolean;
  canCreateOwner: boolean;
};

const INTERNAL = new Set<string>(BOOTSTRAP_INTERNAL_COLLECTIONS);
const DIGEST_EXCLUDED_COLLECTIONS = new Set([
  // These collections change because of ordinary login/rate-limit/audit traffic.
  "rateLimitHits",
  "staffSessions",
  "loginEvents",
  "auditLogs",
]);

function stable(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(source).sort().map((key) => [key, stable(source[key])]),
    );
  }
  return value;
}

function canonical(value: unknown): string {
  return JSON.stringify(stable(value));
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

const IGNORED_INDEX_FIELDS = new Set(["v", "ns", "background", "name", "key"]);

/** Normalize driver-added fields while retaining security-relevant options. */
function indexOptions(index: Document): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(index)) {
    if (IGNORED_INDEX_FIELDS.has(key) || value === undefined) continue;
    if (key === "unique") {
      if (value === true) options.unique = true;
      continue;
    }
    options[key] = value;
  }
  return options;
}

function defaultIndexName(spec: Record<string, unknown>): string {
  return Object.entries(spec).map(([key, direction]) => `${key}_${direction}`).join("_");
}

function summary(index: Document): IndexSummary {
  const options = indexOptions(index);
  return {
    name: String(index.name),
    key: (index.key ?? {}) as Record<string, unknown>,
    ...options,
  };
}

function expectedSummary(def: IndexDef): IndexSummary {
  const options = def.options ?? {};
  return summary({
    ...options,
    name: options.name ?? defaultIndexName(def.spec),
    key: def.spec,
  });
}

function keyCanonical(index: IndexSummary): string {
  // Index key order is significant; do not sort it.
  return JSON.stringify(index.key);
}

function definitionCanonical(index: IndexSummary): string {
  const { name: _name, key: _key, ...options } = index;
  return canonical({ key: index.key, options });
}

function sameDefinition(a: IndexSummary, b: IndexSummary): boolean {
  return a.name === b.name &&
    keyCanonical(a) === keyCanonical(b) &&
    definitionCanonical(a) === definitionCanonical(b);
}

function expectedCatalogDigest(): string {
  return digest({
    collections: APPLICATION_COLLECTION_NAMES,
    indexes: INDEX_DEFINITIONS.map((def) => expectedSummary(def)),
  });
}

/** Stable digest of the expected schema, independent of the target database. */
export function getCatalogDigest(): string {
  return expectedCatalogDigest();
}

async function collectionNames(db: Db): Promise<string[]> {
  const rows = await db.listCollections({}, { nameOnly: true }).toArray();
  return rows.map((row) => row.name).filter((name): name is string => typeof name === "string").sort();
}

async function indexesFor(db: Db, collection: string): Promise<Document[]> {
  return db.collection(collection).listIndexes().toArray();
}

async function countFor(db: Db, collection: string): Promise<number> {
  return db.collection(collection).countDocuments({});
}

/**
 * Compare expected and actual indexes without changing either side. A same-key
 * index with a different name/options is reported as a conflict, never silently
 * treated as a match or dropped.
 */
export function reconcileIndexes(
  expected: readonly IndexDef[],
  actualByCollection: ReadonlyMap<string, readonly Document[]>,
): InitializationPlan["indexes"] & { expectedSummaries: Map<string, IndexSummary> } {
  const existing: IndexIssue[] = [];
  const missing: IndexIssue[] = [];
  const conflicting: IndexIssue[] = [];
  const unexpected: IndexIssue[] = [];
  const expectedSummaries = new Map<string, IndexSummary>();
  const used = new Set<string>();
  let matched = 0;
  let actualCount = 0;

  for (const def of expected) {
    const wanted = expectedSummary(def);
    expectedSummaries.set(`${def.collection}:${wanted.name}`, wanted);
    const actual = actualByCollection.get(def.collection) ?? [];
    let candidate = actual.find((index) => index.name === wanted.name);
    if (!candidate) candidate = actual.find((index) => keyCanonical(summary(index)) === keyCanonical(wanted));
    if (!candidate) {
      missing.push({
        collection: def.collection,
        name: wanted.name,
        kind: "missing",
        reason: "Expected index is absent.",
        expected: wanted,
      });
      continue;
    }
    used.add(`${def.collection}:${candidate.name}`);
    const found = summary(candidate);
    if (!sameDefinition(wanted, found)) {
      conflicting.push({
        collection: def.collection,
        name: wanted.name,
        kind: "conflicting",
        reason: "Index name, key, or options differ from the catalog.",
        expected: wanted,
        actual: found,
      });
    } else {
      matched++;
      existing.push({
        collection: def.collection,
        name: wanted.name,
        kind: "existing",
        reason: "Index matches the application catalog.",
        expected: wanted,
        actual: found,
      });
    }
  }

  for (const [collection, indexes] of actualByCollection) {
    for (const index of indexes) {
      actualCount++;
      if (index.name === "_id_" || used.has(`${collection}:${index.name}`)) continue;
      unexpected.push({
        collection,
        name: String(index.name),
        kind: "unexpected",
        reason: "Index is not in the expected application catalog.",
        actual: summary(index),
      });
    }
  }

  return {
    expectedCount: expected.length,
    actualCount,
    matched,
    existing,
    missing,
    conflicting,
    unexpected,
    preserved: [],
    expectedSummaries,
  };
}

/** Return only the original catalog definitions for indexes missing in a plan. */
export function missingIndexDefinitions(plan: InitializationPlan): IndexDef[] {
  const missing = new Set(plan.indexes.missing.map((issue) => `${issue.collection}:${issue.name}`));
  return INDEX_DEFINITIONS.filter((def) =>
    missing.has(`${def.collection}:${expectedSummary(def).name}`),
  );
}

/**
 * Build a plan using read operations only. `target` is used for response
 * binding; no hostname, URI, credential, document body, or password hash is
 * included in the returned plan.
 */
export async function planInitialization(db: Db, target: BootstrapTarget): Promise<InitializationPlan> {
  try {
    const transactionSupport = await getTransactionSupport(db);
    const allNames = await collectionNames(db);
    const internalCollections = allNames.filter((name) => INTERNAL.has(name));
    const actualCollections = allNames.filter((name) =>
      !name.startsWith("system.") && !INTERNAL.has(name),
    );
    const preservedCollections = actualCollections.filter((name) => PRESERVED.has(name));
    const expected = [...APPLICATION_COLLECTION_NAMES];
    const expectedSet = new Set<string>(expected);
    const actualSet = new Set(actualCollections);
    const missingCollections = expected.filter((name) => !actualSet.has(name));
    const unexpectedCollections: { name: string; documentCount: number }[] = [];
    const documentCounts: Record<string, number> = {};
    const internalDocumentCounts: Record<string, number> = {};

    for (const name of [...new Set([...expected, ...actualCollections, ...internalCollections])].sort()) {
      if (INTERNAL.has(name)) {
        internalDocumentCounts[name] = await countFor(db, name);
        continue;
      }
      if (!actualSet.has(name)) {
        documentCounts[name] = 0;
        continue;
      }
      const count = await countFor(db, name);
      documentCounts[name] = count;
      // `test` is visible in the inventory but is never an application
      // collection or a source of unexpected-data blocking reasons.
      if (!expectedSet.has(name) && !PRESERVED.has(name)) {
        unexpectedCollections.push({ name, documentCount: count });
      }
    }

    const actualByCollection = new Map<string, Document[]>();
    const preservedIndexes: IndexIssue[] = [];
    for (const name of actualCollections) {
      const rows = await indexesFor(db, name);
      if (PRESERVED.has(name)) {
        // Read metadata for operator review only. Do not reconcile, create, or
        // drop indexes on the preserved collection.
        for (const index of rows) {
          preservedIndexes.push({
            collection: name,
            name: String(index.name),
            kind: "preserved",
            reason: "Preserved collection; its indexes were not reconciled or changed.",
            actual: summary(index),
          });
        }
      } else {
        actualByCollection.set(name, rows);
      }
    }
    const reconciliation = reconcileIndexes(INDEX_DEFINITIONS, actualByCollection);
    const { expectedSummaries: _expectedSummaries, ...indexes } = reconciliation;
    indexes.preserved = preservedIndexes;

    let ownerRows: Document[] = [];
    if (actualSet.has("staffAccounts")) {
      ownerRows = await db.collection("staffAccounts").find(
        { rank: "owner" },
        { projection: { _id: 1, username: 1, status: 1, archivedAt: 1, mustChangePassword: 1 } },
      ).toArray();
    }
    const owners: OwnerSummary[] = ownerRows.map((row) => ({
      id: String(row._id),
      username: typeof row.username === "string" ? row.username : "",
      status: typeof row.status === "string" ? row.status : "",
      archived: row.archivedAt !== null && row.archivedAt !== undefined,
      mustChangePassword: row.mustChangePassword === true,
    })).sort((a, b) => a.id.localeCompare(b.id));
    // Keep activeCount backward-compatible as the non-archived count, while
    // exposing explicit active/inactive/archived counts for the operator UI.
    const activeCount = owners.filter((owner) => !owner.archived).length;
    const activeStatusCount = owners.filter((owner) => !owner.archived && owner.status === "active").length;
    const inactiveCount = owners.filter((owner) => !owner.archived && owner.status !== "active").length;
    const archivedCount = owners.length - activeCount;

    const schemaBlockingReasons: string[] = [];
    if (unexpectedCollections.length > 0) schemaBlockingReasons.push("unexpected_collections");
    if (unexpectedCollections.some((collection) => collection.documentCount > 0)) {
      schemaBlockingReasons.push("unexpected_data");
    }
    if (indexes.conflicting.length > 0) schemaBlockingReasons.push("conflicting_indexes");
    if (indexes.unexpected.length > 0) schemaBlockingReasons.push("unexpected_indexes");
    if (!transactionSupport.supported) {
      schemaBlockingReasons.push(transactionSupport.status === "unavailable"
        ? "transactions_unavailable"
        : "transactions_unsupported");
    }
    const ownerBlockingReasons: string[] = [...schemaBlockingReasons];
    if (activeCount > 0) ownerBlockingReasons.push("active_owner_exists");
    // Archived owners are also a review stop: the browser workflow never
    // replaces or resurrects an existing Owner identity.
    if (owners.length > 0) ownerBlockingReasons.push("owner_accounts_present");
    const blockingReasons = [...ownerBlockingReasons];

    const actions = [
      ...missingCollections.map((name) => `create_collection:${name}`),
      ...indexes.missing.map((issue) => `create_index:${issue.collection}:${issue.name}`),
    ];
    const digestCounts = Object.fromEntries(
      Object.entries(documentCounts).filter(([name]) => !DIGEST_EXCLUDED_COLLECTIONS.has(name)),
    );
    const actualIndexes = [...actualByCollection.entries()].map(([collection, rows]) => ({
      collection,
      indexes: rows
        .filter((row) => row.name !== "_id_")
        .map(summary)
        .sort((a, b) => a.name.localeCompare(b.name)),
    }));
    const preserved = preservedCollections.map((name) => ({
      name,
      indexes: preservedIndexes
        .filter((issue) => issue.collection === name)
        .map((issue) => issue.actual)
        .sort((a, b) => String(a?.name ?? "").localeCompare(String(b?.name ?? ""))),
    }));
    // The schema digest deliberately excludes document counts and Owner rows.
    // The full plan digest still covers them, and the transition verifier
    // separately proves that initialization did not change existing data.
    const schemaDigest = digest({
      catalogDigest: getCatalogDigest(),
      actualCollections,
      actualIndexes,
      preserved,
      transactionSupport,
    });
    const planDigest = digest({
      catalogDigest: getCatalogDigest(),
      actualCollections,
      actualIndexes,
      preserved: preservedCollections.map((name) => ({
        name,
        documentCount: documentCounts[name],
        indexes: preservedIndexes
          .filter((issue) => issue.collection === name)
          .map((issue) => issue.actual)
          .sort((a, b) => String(a?.name ?? "").localeCompare(String(b?.name ?? ""))),
      })),
      documentCounts: digestCounts,
      owners,
      transactionSupport,
    });

    return {
      readOnly: true,
      target: { database: target.database },
      generatedAt: new Date().toISOString(),
      catalogDigest: getCatalogDigest(),
      planDigest,
      schemaDigest,
      expectedCollections: expected,
      actualCollections,
      preservedCollections,
      internalCollections,
      internalDocumentCounts,
      missingCollections,
      unexpectedCollections,
      documentCounts,
      transactionSupport,
      indexes,
      owners: {
        activeCount,
        activeStatusCount,
        inactiveCount,
        archivedCount,
        totalCount: owners.length,
        accounts: owners,
      },
      actions,
      schemaBlockingReasons,
      ownerBlockingReasons,
      blockingReasons,
      canInitialize: schemaBlockingReasons.length === 0,
      canCreateOwner: ownerBlockingReasons.length === 0,
    };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    // Do not pass driver messages through: they can contain database values.
    throw new ApiError("service_unavailable", "The initialization plan could not be read safely.");
  }
}
