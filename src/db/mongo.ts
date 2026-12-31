import { stored, prepareRow, hydrate } from "./temporal";
/**
 * Serverless-safe MongoDB access layer.
 *
 * - The client promise is cached on `globalThis`, so warm invocations reuse a
 *   single connection pool instead of opening a new connection per request.
 * - Nothing connects at import time: `next build` never touches MongoDB.
 * - Missing configuration raises a safe 503 ApiError at request time.
 * - All read helpers return API-shaped documents (`id`, never `_id`) so route
 *   code and JSON responses never leak driver internals.
 */
import {
  MongoClient,
  type ClientSession,
  type Collection,
  type CreateIndexesOptions,
  type Document,
  type Filter,
  type FindOptions,
  type IndexDirection,
  type OptionalUnlessRequiredId,
  type Sort,
  type UpdateFilter,
} from "mongodb";
import { ApiError } from "@/lib/errors";
import { mongoDbName, requireMongoUri } from "@/lib/env";
import type { Api, CollectionName } from "@/db/collections";

/* ------------------------------ connection --------------------------- */

const globalForMongo = globalThis as typeof globalThis & {
  __prideMongoClientPromise?: Promise<MongoClient>;
  __prideMongoIndexesPromise?: Promise<void>;
  __prideTransactionsWarned?: boolean;
};

function deriveDbName(uri: string): string {
  try {
    const path = new URL(uri.replace("mongodb+srv://", "https://").replace("mongodb://", "https://"))
      .pathname.replace(/^\//, "");
    if (path) return path.split("?")[0];
  } catch {
    /* fall through to default */
  }
  return "pridehaven";
}

function clientPromise(): Promise<MongoClient> {
  if (!globalForMongo.__prideMongoClientPromise) {
    const uri = requireMongoUri();
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      minPoolSize: 0,
      maxIdleTimeMS: 30_000,
      serverSelectionTimeoutMS: 10_000,
    });
    globalForMongo.__prideMongoClientPromise = client.connect().catch((err) => {
      // Allow a later request to retry instead of caching a dead client.
      globalForMongo.__prideMongoClientPromise = undefined;
      throw err;
    });
  }
  return globalForMongo.__prideMongoClientPromise;
}

export async function getMongoClient(): Promise<MongoClient> {
  try {
    return await clientPromise();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError("service_unavailable", "The database is temporarily unavailable.");
  }
}

export async function getDb() {
  const client = await getMongoClient();
  // clientPromise() already threw a safe error when unconfigured, so this path
  // is unreachable without a URI.
  const uri = process.env.MONGODB_URI ?? "";
  const name = mongoDbName() || deriveDbName(uri);
  const db = client.db(name);
  await ensureIndexes(db);
  return db;
}

export async function collection<T extends Document = Document>(
  name: CollectionName,
): Promise<Collection<T>> {
  const db = await getDb();
  return db.collection<T>(name);
}

/* -------------------------------- indexes ---------------------------- */

export type IndexDef = {
  collection: CollectionName;
  spec: { [key: string]: IndexDirection };
  options?: CreateIndexesOptions;
};

/** The expected application index catalog, shared with read-only planning. */
export const INDEX_DEFINITIONS: readonly IndexDef[] = [
  { collection: "staffAccounts", spec: { username: 1 }, options: { unique: true, name: "username_uq" } },
  { collection: "staffAccounts", spec: { staffCode: 1 }, options: { unique: true, name: "staff_code_uq" } },
  {
    collection: "staffAccounts",
    spec: { discordId: 1 },
    options: {
      unique: true,
      name: "discord_uq",
      partialFilterExpression: { discordId: { $type: "string" } },
    },
  },
  { collection: "staffAccounts", spec: { rank: 1 }, options: { name: "rank_idx" } },
  {
    collection: "staffAccounts",
    spec: { rank: 1, archivedAt: 1 },
    options: {
      unique: true,
      name: "active_owner_uq",
      partialFilterExpression: { rank: "owner", archivedAt: null },
    },
  },
  { collection: "staffAccounts", spec: { status: 1 }, options: { name: "status_idx" } },
  { collection: "staffSessions", spec: { staffId: 1 }, options: { name: "staff_idx" } },
  { collection: "staffSessions", spec: { revokedAt: 1 }, options: { name: "active_idx" } },
  {
    collection: "staffSessions",
    spec: { purgeAt: 1 },
    options: { expireAfterSeconds: 0, name: "ttl_purge_at" },
  },
  { collection: "loginEvents", spec: { staffId: 1 }, options: { name: "staff_idx" } },
  { collection: "loginEvents", spec: { createdAt: -1, _id: -1 }, options: { name: "created_idx" } },
  {
    collection: "rateLimitHits",
    spec: { purgeAt: 1 },
    options: { expireAfterSeconds: 0, name: "ttl_purge_at" },
  },
  { collection: "rateLimitHits", spec: { bucket: 1, createdAt: 1 }, options: { name: "bucket_idx" } },
  {
    collection: "permissionOverrides",
    spec: { scope: 1, subject: 1, permission: 1 },
    options: { unique: true, name: "override_uq" },
  },
  { collection: "auditLogs", spec: { createdAt: -1, _id: -1 }, options: { name: "created_idx" } },
  { collection: "auditLogs", spec: { actorId: 1 }, options: { name: "actor_idx" } },
  { collection: "auditLogs", spec: { action: 1 }, options: { name: "action_idx" } },
  { collection: "staffActivity", spec: { createdAt: -1 }, options: { name: "created_idx" } },
  { collection: "staffActivity", spec: { staffId: 1, createdAt: -1 }, options: { name: "staff_idx" } },
  { collection: "staffRecords", spec: { staffId: 1, createdAt: -1 }, options: { name: "staff_idx" } },
  { collection: "staffHistory", spec: { staffId: 1, occurredAt: -1 }, options: { name: "staff_idx" } },
  { collection: "evaluations", spec: { staffId: 1, createdAt: -1 }, options: { name: "staff_idx" } },
  { collection: "evaluations", spec: { evaluatorId: 1 }, options: { name: "evaluator_idx" } },
  {
    collection: "evaluationSchedules",
    spec: { staffId: 1 },
    options: { unique: true, name: "staff_uq" },
  },
  { collection: "trainingTracks", spec: { status: 1, order: 1 }, options: { name: "status_idx" } },
  { collection: "trainingModules", spec: { trackId: 1, order: 1 }, options: { name: "track_idx" } },
  {
    collection: "trainingProgress",
    spec: { staffId: 1, moduleId: 1 },
    options: { unique: true, name: "progress_uq" },
  },
  {
    collection: "trainingAssignments",
    spec: { staffId: 1, trackId: 1 },
    options: { name: "staff_track_idx" },
  },
  { collection: "trainingAssignments", spec: { trackId: 1 }, options: { name: "track_idx" } },
  { collection: "documents", spec: { slug: 1 }, options: { unique: true, name: "slug_uq" } },
  { collection: "documents", spec: { category: 1, status: 1 }, options: { name: "category_idx" } },
  {
    collection: "documentRevisions",
    spec: { documentId: 1, version: -1 },
    options: { unique: true, name: "revision_uq" },
  },
  { collection: "documentCollaborators", spec: { documentId: 1 }, options: { name: "doc_idx" } },
  { collection: "documentCollaborators", spec: { staffId: 1 }, options: { name: "staff_idx" } },
  { collection: "documentBookmarks", spec: { staffId: 1 }, options: { name: "staff_idx" } },
  { collection: "teams", spec: { slug: 1 }, options: { unique: true, name: "slug_uq" } },
  { collection: "teamMembers", spec: { teamId: 1 }, options: { name: "team_idx" } },
  { collection: "teamBulletins", spec: { teamId: 1, createdAt: -1 }, options: { name: "team_idx" } },
  { collection: "commendations", spec: { staffId: 1, createdAt: -1 }, options: { name: "staff_idx" } },
  { collection: "announcements", spec: { status: 1, createdAt: -1 }, options: { name: "status_idx" } },
  { collection: "announcementReads", spec: { announcementId: 1 }, options: { name: "ann_idx" } },
  { collection: "requests", spec: { status: 1, createdAt: -1 }, options: { name: "status_idx" } },
  { collection: "suggestions", spec: { status: 1, createdAt: -1 }, options: { name: "status_idx" } },
  { collection: "suggestionVotes", spec: { suggestionId: 1 }, options: { name: "sug_idx" } },
  { collection: "calendarEvents", spec: { startsAt: 1 }, options: { name: "start_idx" } },
  { collection: "notifications", spec: { staffId: 1, createdAt: -1 }, options: { name: "staff_idx" } },
  { collection: "changelogs", spec: { releasedAt: -1 }, options: { name: "released_idx" } },
  { collection: "applications", spec: { slug: 1 }, options: { unique: true, name: "slug_uq" } },
  {
    collection: "applicationSubmissions",
    spec: { applicationId: 1, createdAt: -1 },
    options: { name: "app_idx" },
  },
  {
    collection: "applicationSubmissions",
    spec: { createdAt: -1, _id: -1 },
    options: { name: "created_idx" },
  },
  { collection: "profileLinks", spec: { staffId: 1 }, options: { name: "staff_idx" } },
  { collection: "backgrounds", spec: { ownerId: 1 }, options: { name: "owner_idx" } },
];

type Db = ReturnType<MongoClient["db"]>;

export type TransactionSupport = {
  supported: boolean;
  status: "supported" | "standalone" | "not_primary" | "unavailable";
};

/**
 * Inspect transaction capability without performing a write. A standalone
 * server has no replica-set name; a replica-set secondary is not a writable
 * primary. Mongos is transaction-capable and is handled separately.
 */
export async function getTransactionSupport(db: Db): Promise<TransactionSupport> {
  try {
    const hello = await db.command({ hello: 1 });
    if (hello.msg === "isdbgrid") return { supported: true, status: "supported" };
    if (typeof hello.setName === "string" && hello.setName.length > 0) {
      return hello.isWritablePrimary === true
        ? { supported: true, status: "supported" }
        : { supported: false, status: "not_primary" };
    }
    return { supported: false, status: "standalone" };
  } catch {
    // Driver messages can contain connection values; never expose them here.
    return { supported: false, status: "unavailable" };
  }
}

/** Refuse execution before internal or application schema writes when unsafe. */
export async function assertTransactionSupport(db: Db): Promise<void> {
  const support = await getTransactionSupport(db);
  if (support.supported) return;
  const message = support.status === "standalone"
    ? "Bootstrap requires a replica set or another transaction-capable MongoDB deployment; no schema changes were made."
    : support.status === "not_primary"
      ? "Bootstrap requires a writable MongoDB primary; no schema changes were made."
      : "Bootstrap transaction support could not be verified; no schema changes were made.";
  throw new ApiError("service_unavailable", message);
}

/**
 * Create the expected indexes without consulting the warm-instance cache.
 * Bootstrap reconciliation passes only the missing definitions after it has
 * reviewed a read-only plan; ordinary requests continue to use all definitions.
 */
export async function ensureCatalogIndexes(
  db: Db,
  definitions: readonly IndexDef[] = INDEX_DEFINITIONS,
): Promise<void> {
  const byCollection = new Map<CollectionName, IndexDef[]>();
  for (const def of definitions) {
    const list = byCollection.get(def.collection) ?? [];
    list.push(def);
    byCollection.set(def.collection, list);
  }
  const failedCollections: string[] = [];
  await Promise.all(
    [...byCollection.entries()].map(async ([name, defs]) => {
      try {
        await db
          .collection(name)
          .createIndexes(defs.map((d) => ({ key: d.spec, ...d.options })));
      } catch (err) {
        // Index errors can indicate missing uniqueness/TTL guarantees. Do
        // not serve requests against a partially initialized schema, and
        // never log raw driver errors (they may contain database values).
        const code = typeof err === "object" && err !== null && "code" in err
          && typeof (err as { code?: unknown }).code === "number"
          ? (err as { code: number }).code
          : undefined;
        console.error(
          JSON.stringify({
            level: "error",
            category: "index_build_failed",
            collection: name,
            ...(code === undefined ? {} : { code }),
            timestamp: new Date().toISOString(),
          }),
        );
        failedCollections.push(name);
      }
    }),
  );
  if (failedCollections.length) {
    throw new ApiError("service_unavailable", "Database indexes are not ready.");
  }
}

/** Idempotent index setup, executed once per warm serverless instance. */
export async function ensureIndexes(db: Db): Promise<void> {
  if (!globalForMongo.__prideMongoIndexesPromise) {
    globalForMongo.__prideMongoIndexesPromise = ensureCatalogIndexes(db).catch((err) => {
      globalForMongo.__prideMongoIndexesPromise = undefined;
      throw err;
    });
  }
  await globalForMongo.__prideMongoIndexesPromise;
}

/* ------------------------------ serialization ------------------------ */

export function api<T extends { _id: string }>(doc: T): Api<Omit<T, "_id">> {
  const { _id, ...rest } = doc;
  return { ...(hydrate(rest) as Omit<T, "_id">), id: _id };
}

export function apiList<T extends { _id: string }>(docs: T[]): Api<Omit<T, "_id">>[] {
  return docs.map(api);
}

/* ------------------------------- CRUD helpers ------------------------ */

export type ListOptions = {
  sort?: Sort;
  skip?: number;
  limit?: number;
  projection?: FindOptions["projection"];
};

export async function findById<T extends { _id: string }>(
  name: CollectionName,
  id: string,
  session?: ClientSession,
): Promise<Api<Omit<T, "_id">> | null> {
  const col = await collection(name);
  const doc = await col.findOne(
    { _id: id } as unknown as Filter<Document>,
    session ? { session } : {},
  );
  return doc ? api(doc as unknown as T) : null;
}

export async function findOne<T extends { _id: string }>(
  name: CollectionName,
  filter: Filter<T>,
): Promise<Api<Omit<T, "_id">> | null> {
  const col = await collection(name);
  const doc = await col.findOne(stored(filter) as Filter<Document>);
  return doc ? api(doc as unknown as T) : null;
}

export async function findMany<T extends { _id: string }>(
  name: CollectionName,
  filter: Filter<T> = {},
  opts: ListOptions = {},
): Promise<Api<Omit<T, "_id">>[]> {
  const col = await collection(name);
  const cursor = col.find(stored(filter) as Filter<Document>, { projection: opts.projection });
  if (opts.sort) cursor.sort(opts.sort);
  if (opts.skip !== undefined) cursor.skip(Math.max(0, Math.trunc(opts.skip)));
  if (opts.limit !== undefined) cursor.limit(opts.limit);
  return apiList((await cursor.toArray()) as unknown as T[]);
}

export async function insertDoc<T extends { _id: string }>(
  name: CollectionName,
  doc: T,
  session?: ClientSession,
): Promise<Api<Omit<T, "_id">>> {
  const col = await collection(name);
  const row = prepareRow(name,doc,true);
  await col.insertOne(row as OptionalUnlessRequiredId<Document>, session ? { session } : {});
  return api(row as T);
}

export async function insertManyDocs<T extends { _id: string }>(
  name: CollectionName,
  docs: T[],
  session?: ClientSession,
): Promise<void> {
  if (!docs.length) return;
  const col = await collection(name);
  await col.insertMany(
    docs.map(doc => prepareRow(name, doc, true)) as OptionalUnlessRequiredId<Document>[],
    session ? { session } : {},
  );
}

/** Update by id, then return the fresh document (null when not found). */
export async function updateById<T extends { _id: string } = Document & { _id: string }>(
  name: CollectionName,
  id: string,
  set: Record<string, unknown>,
  session?: ClientSession,
): Promise<Api<Omit<T, "_id">> | null> {
  const col = await collection(name);
  const opts = session ? { session } : {};
  const result = await col.updateOne(
    { _id: id } as unknown as Filter<Document>,
    { $set: prepareRow(name,set,false) } as UpdateFilter<Document>,
    opts,
  );
  if (!result.matchedCount) return null;
  const doc = await col.findOne({ _id: id } as unknown as Filter<Document>, opts);
  return doc ? api(doc as unknown as T) : null;
}

/** Update the first match, then return the fresh document (null when not found). */
export async function updateOneGet<T extends { _id: string }>(
  name: CollectionName,
  filter: Filter<T>,
  set: Record<string, unknown>,
  session?: ClientSession,
): Promise<Api<Omit<T, "_id">> | null> {
  const col = await collection(name);
  const opts = session ? { session } : {};
  const result = await col.updateOne(
    stored(filter) as Filter<Document>,
    { $set: prepareRow(name,set,false) } as UpdateFilter<Document>,
    opts,
  );
  if (!result.matchedCount) return null;
  const doc = await col.findOne(stored(filter) as Filter<Document>, opts);
  return doc ? api(doc as unknown as T) : null;
}

/**
 * Atomically update the first document matching `filter` and return the
 * UPDATED document in a single round trip (`findOneAndUpdate`). Null when
 * nothing matched. Use this with a version predicate for optimistic
 * concurrency: unlike update-then-read helpers, the match cannot be
 * invalidated by a concurrent writer between the update and the read, so it
 * stays correct even outside multi-document transactions.
 */
export async function findOneAndUpdateGet<T extends { _id: string }>(
  name: CollectionName,
  filter: Filter<T>,
  set: Record<string, unknown>,
  session?: ClientSession,
): Promise<Api<Omit<T, "_id">> | null> {
  const col = await collection(name);
  const doc = await col.findOneAndUpdate(
    stored(filter) as Filter<Document>,
    { $set: prepareRow(name,set,false) } as UpdateFilter<Document>,
    { returnDocument: "after", ...(session ? { session } : {}) },
  );
  return doc ? api(doc as unknown as T) : null;
}

export async function updateManyDocs<T extends { _id: string }>(
  name: CollectionName,
  filter: Filter<T>,
  set: Record<string, unknown>,
  session?: ClientSession,
): Promise<number> {
  const col = await collection(name);
  const result = await col.updateMany(
    stored(filter) as Filter<Document>,
    { $set: prepareRow(name,set,false) } as UpdateFilter<Document>,
    session ? { session } : {},
  );
  return result.modifiedCount;
}

/**
 * Upsert, then return the fresh document. `insert` fields are only applied on
 * insert (`$setOnInsert`).
 */
export async function upsertGet<T extends { _id: string }>(
  name: CollectionName,
  filter: Filter<T>,
  set: Record<string, unknown>,
  insert: Record<string, unknown>,
  session?: ClientSession,
): Promise<Api<Omit<T, "_id">>> {
  const col = await collection(name);
  const opts = session ? { session } : {};
  // MongoDB rejects one update that writes the same path twice ("Updating the
  // path 'x' would create a conflict at 'x'"), and callers routinely list a
  // default in `insert` for a field they also set — a collaborator row's `role`
  // is exactly that. The explicit `$set` wins, so the shadowed defaults are
  // dropped from `$setOnInsert` instead of failing the write.
  // Read-or-create upserts must not advance updatedAt on reads.
  const values = Object.keys(set).length ? prepareRow(name, set, false) : {};
  const setPaths = Object.keys(values);
  const shadowed = (key: string) =>
    setPaths.some((path) => path === key || path.startsWith(`${key}.`) || key.startsWith(`${path}.`));
  const onInsert = Object.fromEntries(Object.entries(prepareRow(name,insert,true)).filter(([key]) => !shadowed(key)));
  await col.updateOne(
    stored(filter) as Filter<Document>,
    { $set: values, $setOnInsert: onInsert } as UpdateFilter<Document>,
    { ...opts, upsert: true },
  );
  const doc = await col.findOne(stored(filter) as Filter<Document>, opts);
  if (!doc) throw new Error(`Upsert for ${name} did not produce a document.`);
  return api(doc as unknown as T);
}

export async function deleteOneDoc<T extends { _id: string }>(
  name: CollectionName,
  filter: Filter<T>,
  session?: ClientSession,
): Promise<number> {
  const col = await collection(name);
  const result = await col.deleteOne(stored(filter) as Filter<Document>, session ? { session } : {});
  return result.deletedCount;
}

export async function deleteManyDocs<T extends { _id: string }>(
  name: CollectionName,
  filter: Filter<T>,
  session?: ClientSession,
): Promise<number> {
  const col = await collection(name);
  const result = await col.deleteMany(stored(filter) as Filter<Document>, session ? { session } : {});
  return result.deletedCount;
}

export async function countDocs<T extends { _id: string }>(
  name: CollectionName,
  filter: Filter<T> = {},
): Promise<number> {
  const col = await collection(name);
  return col.countDocuments(stored(filter) as Filter<Document>);
}

export function isDupKeyError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === 11000
  );
}

/* ------------------------------ transactions ------------------------- */

/**
 * Run `fn` inside a MongoDB transaction when the deployment supports it
 * (replica set / Atlas, including the free tier). Standalone single-node
 * servers — e.g. a bare local `mongod` without `--replSet` — reject
 * transactions; in that case the work is retried once WITHOUT a transaction
 * so development and degraded environments keep working. Production on Atlas
 * always takes the transactional path.
 */
export async function withTransaction<T>(
  fn: (session: ClientSession | undefined) => Promise<T>,
): Promise<T> {
  const client = await getMongoClient();
  const session = client.startSession();
  try {
    try {
      let result!: T;
      await session.withTransaction(async () => {
        result = await fn(session);
      });
      return result;
    } catch (err) {
      if (isTransactionsUnsupported(err)) {
        warnTransactionsUnavailable();
        return fn(undefined);
      }
      throw err;
    }
  } finally {
    await session.endSession();
  }
}

/**
 * Multi-document writes silently losing atomicity would be a data-integrity
 * trap, so a deployment on a standalone MongoDB says so — once per instance.
 * (Atlas is always a replica set and never reaches this.)
 */
function warnTransactionsUnavailable() {
  if (globalForMongo.__prideTransactionsWarned) return;
  globalForMongo.__prideTransactionsWarned = true;
  console.warn(
    JSON.stringify({
      level: "warn",
      category: "transactions_unavailable",
      timestamp: new Date().toISOString(),
      message:
        "MongoDB is not a replica set: multi-document writes run WITHOUT a transaction. Use a replica set (MongoDB Atlas always is) in production.",
    }),
  );
}

export function isTransactionsUnsupported(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const code = (err as { code?: unknown }).code;
  const message = err instanceof Error ? err.message : String(err);
  return (
    code === 20 || // IllegalOperation
    /Transaction numbers are only allowed on a replica set member or mongos/i.test(message) ||
    /replica set/i.test(message)
  );
}

/** Composite `_id` for edge documents (members, votes, reads, ...). */
export function edgeId(a: string, b: string): string {
  return `${a}::${b}`;
}
