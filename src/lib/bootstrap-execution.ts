/**
 * MFA access, durable bootstrap runs, and transactional Owner creation.
 *
 * The run record is the recovery boundary: it contains a scrypt hash, never a
 * plaintext password. Owner insertion and run completion commit in one MongoDB
 * transaction. A standalone server is refused instead of using the application's
 * non-transactional fallback, because a partial first-Owner write is not safe.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Db, Document } from "mongodb";
import {
  assertTransactionSupport,
  ensureCatalogIndexes,
  getMongoClient,
  isDupKeyError,
  isTransactionsUnsupported,
} from "@/db/mongo";
import type { StaffAccountDoc } from "@/db/collections";
import {
  getCatalogDigest,
  missingIndexDefinitions,
  planInitialization,
  type InitializationPlan,
} from "@/db/initialization";
import { ApiError } from "@/lib/errors";
import { clientIp, readJson } from "@/lib/http";
import { hashPassword, verifyPassword } from "@/lib/password-hasher.js";
import {
  assertBootstrapFeature,
  assertBootstrapMutationRequest,
  getBootstrapDb,
  getBootstrapTarget,
  requireBootstrapAccess,
} from "@/lib/bootstrap-target";
import {
  createBootstrapAccessToken,
  verifyTotp,
} from "@/lib/bootstrap-mfa";
import {
  readOptionalOriginalPlanDigest,
  readOptionalPasswordPair,
  readOptionalPlanDigest,
  readOptionalRunId,
  readOwnerIdentity,
  validateMfaCode,
  validateNewOwnerCredentials,
  type OwnerIdentityInput,
} from "@/lib/bootstrap-validation";
import {
  BOOTSTRAP_RATE_LIMITS_COLLECTION,
  BOOTSTRAP_RUNS_COLLECTION,
  type BootstrapRunStatus,
  type BootstrapRunSummary,
  type BootstrapTarget,
} from "@/lib/bootstrap-types";

const RUN_TTL_MS = 24 * 60 * 60 * 1000;
const LEASE_TTL_MS = 5 * 60 * 1000;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RUN_STATUSES = new Set<BootstrapRunStatus>(["prepared", "running", "completed", "failed"]);

type RunDocument = Document & {
  _id: string;
  version: 1;
  targetFingerprint: string;
  catalogDigest: string;
  planDigest: string;
  status: BootstrapRunStatus;
  identityDigest: string;
  username: string;
  displayName: string;
  email: string;
  ownerId: string;
  staffCode: string | null;
  /** Null after completion; never returned by any route. */
  passwordHash: string | null;
  mfaStep: number | null;
  mfaVerifiedAt: Date | null;
  leaseHash: string | null;
  leaseExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  completedAt: Date | null;
  failedAt: Date | null;
};

type RateLimitDocument = Document & {
  _id: string;
  bucket: string;
  windowStart: string;
  count: number;
  purgeAt: Date;
  createdAt: Date;
  updatedAt: Date;
};

export type BootstrapExecutionResult = {
  ok: true;
  status: "completed";
  run: BootstrapRunSummary;
  owner: { id: string; staffCode: string; username: string; mustChangePassword: boolean };
};

function read(name: string): string | undefined {
  const value = process.env[name];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function hashValue(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function identityDigest(identity: OwnerIdentityInput): string {
  return hashValue(JSON.stringify({
    username: identity.username,
    displayName: identity.displayName,
    email: identity.email,
  }));
}

function sameIdentity(identity: OwnerIdentityInput, run: RunDocument): boolean {
  return identity.username === run.username &&
    identity.displayName === run.displayName &&
    identity.email === run.email;
}

/** Deterministic per target+catalog, so a lost response does not lose the run. */
export function bootstrapRunId(target: BootstrapTarget, catalogDigest = getCatalogDigest()): string {
  return `boot_${hashValue(`${target.fingerprint}:${catalogDigest}`).slice(0, 32)}`;
}

function dateString(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new ApiError("service_unavailable", "Bootstrap run state is invalid.");
  }
  return date.toISOString();
}

/** Explicit allow-list: passwordHash, identityDigest, leases and MFA state never leave. */
function runSummary(run: RunDocument): BootstrapRunSummary {
  if (!RUN_STATUSES.has(run.status) || typeof run.username !== "string") {
    throw new ApiError("service_unavailable", "Bootstrap run state is invalid.");
  }
  // Runs written by an older revision may not have a plan digest. Expose that
  // unsafe state for review rather than making the entire inventory unavailable;
  // incomplete execution below refuses to resume it.
  const planDigest = typeof run.planDigest === "string" && /^[a-f0-9]{64}$/.test(run.planDigest)
    ? run.planDigest
    : null;
  return {
    id: run._id,
    status: run.status,
    username: run.username,
    planDigest,
    createdAt: dateString(run.createdAt),
    updatedAt: dateString(run.updatedAt),
    completedAt: run.completedAt ? dateString(run.completedAt) : null,
    expiresAt: dateString(run.expiresAt),
  };
}

function assertRunNotExpired(run: RunDocument): void {
  if (run.status === "completed") return;
  const expiresAt = new Date(run.expiresAt);
  if (Number.isNaN(expiresAt.getTime())) {
    throw new ApiError("service_unavailable", "Bootstrap run state is invalid.");
  }
  if (expiresAt.getTime() <= Date.now()) {
    throw new ApiError("conflict", "The durable run expired; review the database before starting again.");
  }
}

/** A completed retry is idempotent only while the same active Owner still exists. */
async function completedResult(db: Db, run: RunDocument): Promise<BootstrapExecutionResult> {
  if (!run.staffCode || run.passwordHash !== null) {
    throw new ApiError("service_unavailable", "Bootstrap run state is invalid.");
  }
  const owner = await db.collection<StaffAccountDoc>("staffAccounts").findOne(
    { _id: run.ownerId, rank: "owner", archivedAt: null },
    { projection: { _id: 1, username: 1, staffCode: 1, status: 1, mustChangePassword: 1 } },
  );
  if (
    !owner ||
    owner.status !== "active" ||
    owner.username !== run.username ||
    owner.staffCode !== run.staffCode
  ) {
    throw new ApiError("conflict", "The Owner state changed; review a fresh plan before retrying.");
  }
  return {
    ok: true,
    status: "completed",
    run: runSummary(run),
    owner: {
      id: owner._id,
      staffCode: owner.staffCode,
      username: owner.username,
      mustChangePassword: owner.mustChangePassword === true,
    },
  };
}

async function findRun(db: Db, id: string): Promise<RunDocument | null> {
  return db.collection<RunDocument>(BOOTSTRAP_RUNS_COLLECTION).findOne({ _id: id });
}

async function latestRun(
  db: Db,
  target: BootstrapTarget,
  catalogDigest = getCatalogDigest(),
): Promise<RunDocument | null> {
  return db.collection<RunDocument>(BOOTSTRAP_RUNS_COLLECTION).findOne(
    { targetFingerprint: target.fingerprint, catalogDigest },
    { sort: { createdAt: -1 } },
  );
}

/** Internal collections are created only after an explicitly enabled request. */
export async function ensureBootstrapInternalIndexes(db: Db): Promise<void> {
  const runs = db.collection(BOOTSTRAP_RUNS_COLLECTION);
  const limits = db.collection(BOOTSTRAP_RATE_LIMITS_COLLECTION);
  await runs.createIndex({ expiresAt: 1 }, { name: "ttl_expires_at", expireAfterSeconds: 0 });
  await runs.createIndex({ status: 1, updatedAt: -1 }, { name: "status_idx" });
  await limits.createIndex({ purgeAt: 1 }, { name: "ttl_purge_at", expireAfterSeconds: 0 });
  await limits.createIndex({ bucket: 1, windowStart: 1 }, { name: "bucket_idx" });
}

async function claimRateLimit(
  db: Db,
  bucket: string,
  max: number,
  nowMs: number,
): Promise<void> {
  const windowStartMs = Math.floor(nowMs / RATE_WINDOW_MS) * RATE_WINDOW_MS;
  const id = `${bucket}::${windowStartMs}`;
  const now = new Date(nowMs);
  const result = await db.collection<RateLimitDocument>(BOOTSTRAP_RATE_LIMITS_COLLECTION).findOneAndUpdate(
    { _id: id },
    {
      $inc: { count: 1 },
      $setOnInsert: {
        bucket,
        windowStart: new Date(windowStartMs).toISOString(),
        purgeAt: new Date(windowStartMs + RATE_WINDOW_MS),
        createdAt: now,
        updatedAt: now,
      },
    },
    { upsert: true, returnDocument: "after" },
  );
  if (!result || typeof result.count !== "number") {
    throw new ApiError("service_unavailable", "Bootstrap rate limiting is unavailable.");
  }
  if (result.count > max) {
    throw new ApiError("rate_limited", "Too many bootstrap attempts. Please slow down.", {
      retryAfterSeconds: Math.max(1, Math.ceil((windowStartMs + RATE_WINDOW_MS - nowMs) / 1000)),
    });
  }
}

async function enforceBootstrapRateLimit(db: Db, req: Request, action: "access" | "execute"): Promise<void> {
  const ipHash = hashValue(clientIp(req) ?? "unknown").slice(0, 24);
  const now = Date.now();
  await claimRateLimit(db, `bootstrap:${action}:ip:${ipHash}`, 10, now);
  await claimRateLimit(db, `bootstrap:${action}:global`, 60, now);
}

async function verifyRequestTotp(code: string): Promise<{ step: number }> {
  const secret = read("BOOTSTRAP_MFA_SECRET");
  if (!secret) throw new ApiError("service_unavailable", "Bootstrap MFA is not configured.");
  let verification: ReturnType<typeof verifyTotp>;
  try {
    verification = verifyTotp(secret, code);
  } catch {
    throw new ApiError("service_unavailable", "Bootstrap MFA is not configured correctly.");
  }
  if (!verification.valid || verification.step === null) {
    throw new ApiError("invalid_credentials", "Invalid MFA code.");
  }
  return { step: verification.step };
}

/** POST /api/bootstrap/access: verify MFA and issue only a private access cookie. */
export async function createBootstrapAccess(req: Request): Promise<{ token: string; expiresAt: string }> {
  assertBootstrapFeature("planning");
  assertBootstrapMutationRequest(req);
  const target = getBootstrapTarget("planning");
  const body = await readJson(req);
  const code = validateMfaCode(body);
  const db = await getBootstrapDb(target);
  // Access throttling and its internal indexes are writes too. Check the
  // deployment before creating them so a standalone target is never modified.
  await assertTransactionSupport(db);
  await ensureBootstrapInternalIndexes(db);
  await enforceBootstrapRateLimit(db, req, "access");
  await verifyRequestTotp(code);
  return createBootstrapAccessToken(target.fingerprint);
}

/** GET /api/bootstrap/plan: read-only plan plus a safe durable-run summary. */
export async function getBootstrapPlan(
  req: Request,
): Promise<InitializationPlan & { run: BootstrapRunSummary | null }> {
  assertBootstrapFeature("planning");
  const target = getBootstrapTarget("planning");
  requireBootstrapAccess(req, target);
  const db = await getBootstrapDb(target);
  const [plan, run] = await Promise.all([
    planInitialization(db, target),
    latestRun(db, target),
  ]);
  return { ...plan, run: run ? runSummary(run) : null };
}

/** Create only collections identified as missing by the reviewed plan. */
async function createMissingCollections(db: Db, plan: InitializationPlan): Promise<void> {
  for (const name of plan.missingCollections) {
    try {
      await db.createCollection(name);
    } catch (err) {
      const code = typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
      if (code !== 48) throw err; // NamespaceExists: another initializer won the race.
    }
  }
}

/** Reuse the normal index initializer with only the missing definitions. */
async function createMissingIndexes(db: Db, plan: InitializationPlan): Promise<void> {
  const missing = missingIndexDefinitions(plan);
  if (missing.length > 0) await ensureCatalogIndexes(db, missing);
}

async function releaseRun(db: Db, runId: string, leaseHash: string): Promise<void> {
  try {
    await db.collection<RunDocument>(BOOTSTRAP_RUNS_COLLECTION).updateOne(
      { _id: runId, status: "running", leaseHash },
      {
        $set: { status: "failed", failedAt: new Date(), updatedAt: new Date() },
        $unset: { leaseHash: "", leaseExpiresAt: "" },
      },
    );
  } catch {
    // The lease expires naturally; preserve the original, safe error.
  }
}

function ownerDocument(run: RunDocument, staffCode: string, now: Date): StaffAccountDoc {
  if (!run.passwordHash) throw new ApiError("conflict", "The durable Owner credential is unavailable.");
  return {
    _id: run.ownerId,
    staffCode,
    username: run.username,
    email: run.email,
    displayName: run.displayName,
    passwordHash: run.passwordHash,
    rank: "owner",
    status: "active",
    standing: "good",
    standingReason: null,
    statusSince: now,
    mustChangePassword: true,
    tokenVersion: 1,
    discordId: null,
    discordUsername: null,
    avatarUrl: null,
    bannerUrl: null,
    birthday: null,
    timezone: null,
    pronouns: null,
    bio: null,
    joinedAt: now.toISOString().slice(0, 10),
    lastActiveAt: null,
    settings: {},
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: null,
    updatedBy: null,
  };
}

/**
 * The only path that inserts an Owner. Transactions are mandatory here; the
 * application's standalone fallback is intentionally not used.
 */
async function completeOwnerTransaction(
  db: Db,
  run: RunDocument,
  leaseHash: string,
): Promise<BootstrapExecutionResult> {
  const client = await getMongoClient();
  const session = client.startSession();
  try {
    let result!: BootstrapExecutionResult;
    try {
      await session.withTransaction(async () => {
        const runs = db.collection<RunDocument>(BOOTSTRAP_RUNS_COLLECTION);
        const current = await runs.findOne({ _id: run._id }, { session });
        if (!current || current.status !== "running" || current.leaseHash !== leaseHash) {
          throw new ApiError("conflict", "The bootstrap run changed; refresh and try again.");
        }
        if (!current.passwordHash) {
          throw new ApiError("conflict", "The durable Owner credential is unavailable.");
        }
        const accounts = db.collection<StaffAccountDoc>("staffAccounts");
        // Check every Owner, including archived identities. The planner also
        // blocks them; this transaction check closes the ordinary race window
        // without replacing or resurrecting any existing identity.
        const ownerCount = await accounts.countDocuments(
          { rank: "owner" },
          { session },
        );
        if (ownerCount !== 0) {
          throw new ApiError("conflict", "An Owner already exists; no changes were made.");
        }
        const username = await accounts.findOne(
          { username: current.username },
          { projection: { _id: 1 }, session },
        );
        if (username) throw new ApiError("conflict", "Username already taken; no changes were made.");

        const top = await accounts.find(
          {},
          { projection: { staffCode: 1 }, session },
        ).sort({ staffCode: -1 }).limit(1).toArray();
        const last = top[0]?.staffCode ?? "PH-0000";
        const n = Number(String(last).replace("PH-", "")) || 0;
        const staffCode = `PH-${String(n + 1).padStart(4, "0")}`;
        const now = new Date();
        const doc = ownerDocument(current, staffCode, now);
        await accounts.insertOne(doc, { session });

        const completed = await runs.findOneAndUpdate(
          { _id: current._id, status: "running", leaseHash },
          {
            $set: {
              status: "completed",
              staffCode,
              passwordHash: null,
              completedAt: now,
              updatedAt: now,
            },
            $unset: { leaseHash: "", leaseExpiresAt: "" },
          },
          { session, returnDocument: "after" },
        );
        if (!completed) throw new ApiError("conflict", "The bootstrap run changed; refresh and try again.");
        result = {
          ok: true,
          status: "completed",
          run: runSummary(completed),
          owner: {
            id: doc._id,
            staffCode,
            username: doc.username,
            mustChangePassword: true,
          },
        };
      }, {
        readConcern: { level: "snapshot" },
        writeConcern: { w: "majority" },
      });
      return result;
    } catch (err) {
      if (isTransactionsUnsupported(err)) {
        throw new ApiError(
          "service_unavailable",
          "Bootstrap requires a MongoDB replica set with transaction support; no Owner was inserted.",
        );
      }
      if (err instanceof ApiError) throw err;
      if (isDupKeyError(err)) {
        throw new ApiError("conflict", "Owner or username already exists; no changes were made.");
      }
      throw err;
    }
  } finally {
    await session.endSession();
  }
}

async function executeDatabase({
  db,
  target,
  req,
  body,
}: {
  db: Db;
  target: BootstrapTarget;
  req: Request;
  body: Record<string, unknown>;
}): Promise<BootstrapExecutionResult> {
  const code = validateMfaCode(body);
  const suppliedRunId = readOptionalRunId(body);
  const suppliedPlanDigest = readOptionalPlanDigest(body);
  const suppliedOriginalPlanDigest = readOptionalOriginalPlanDigest(body);
  // This is a read-only hello check and must precede every schema write,
  // including the application catalog and its indexes.
  await assertTransactionSupport(db);
  await ensureBootstrapInternalIndexes(db);
  await enforceBootstrapRateLimit(db, req, "execute");
  const mfa = await verifyRequestTotp(code);

  const catalogDigest = getCatalogDigest();
  const runId = bootstrapRunId(target, catalogDigest);
  if (suppliedRunId && suppliedRunId !== runId) {
    throw new ApiError("conflict", "The durable run does not belong to this target and catalog.");
  }
  let run = await findRun(db, runId);
  if (run && (run.targetFingerprint !== target.fingerprint || run.catalogDigest !== catalogDigest)) {
    throw new ApiError("conflict", "The durable run does not belong to this target and catalog.");
  }
  if (run) assertRunNotExpired(run);
  // A completed run is idempotent and performs no write, even if the browser
  // retries with the same authenticator step after a lost response.
  if (run?.status === "completed") {
    return completedResult(db, run);
  }
  if (run && (typeof run.planDigest !== "string" || !/^[a-f0-9]{64}$/.test(run.planDigest))) {
    throw new ApiError(
      "conflict",
      "The durable run has no valid original plan digest; manual review is required before recovery.",
    );
  }

  const pair = readOptionalPasswordPair(body);
  let suppliedIdentity = readOwnerIdentity(body, false);
  let newPassword: string | null = null;
  if (!run) {
    const credentials = validateNewOwnerCredentials(body);
    suppliedIdentity = credentials.identity;
    newPassword = credentials.password;
  } else {
    if (suppliedIdentity && !sameIdentity(suppliedIdentity, run)) {
      throw new ApiError("conflict", "The durable run identity does not match.");
    }
    if (pair) {
      if (!run.passwordHash || !await verifyPassword(pair.password, run.passwordHash)) {
        throw new ApiError("invalid_credentials", "The durable Owner credential could not be verified.");
      }
    }
    if (!run.passwordHash) throw new ApiError("conflict", "The durable Owner credential is unavailable.");
  }

  const plan = await planInitialization(db, target);
  if (run) {
    if (plan.blockingReasons.length > 0) {
      throw new ApiError("conflict", "The database changed; review a fresh plan before resuming.");
    }
    if (!suppliedPlanDigest || !suppliedOriginalPlanDigest) {
      throw new ApiError(
        "bad_request",
        "Both planDigest and originalPlanDigest are required when resuming a bootstrap run.",
      );
    }
    // The original digest binds the durable run to the identity/review that
    // created it. The current digest binds this attempt to the freshly reviewed
    // database state, including any partial schema changes from an interruption.
    if (suppliedOriginalPlanDigest !== run.planDigest) {
      throw new ApiError("conflict", "The original bootstrap plan does not match this durable run.");
    }
    if (suppliedPlanDigest !== plan.planDigest) {
      throw new ApiError("conflict", "The reviewed plan is stale; refresh it before resuming.");
    }
  } else {
    if (!plan.canInitialize || suppliedPlanDigest !== plan.planDigest) {
      throw new ApiError("conflict", "The database is not ready or the reviewed plan is stale.");
    }
  }

  const identity: OwnerIdentityInput = run
    ? { username: run.username, displayName: run.displayName, email: run.email }
    : suppliedIdentity!;
  if (!run) {
    // Refuse an ordinary duplicate before creating a durable run bound to the
    // rejected identity. The transaction below remains the final race guard.
    const accounts = db.collection<StaffAccountDoc>("staffAccounts");
    const [duplicate, existingOwner] = await Promise.all([
      accounts.findOne({ username: identity.username }, { projection: { _id: 1 } }),
      accounts.findOne({ rank: "owner" }, { projection: { _id: 1 } }),
    ]);
    if (duplicate || existingOwner) {
      throw new ApiError("conflict", "An Owner or username already exists; no changes were made.");
    }
  }
  const expectedIdentityDigest = run?.identityDigest ?? identityDigest(identity);
  if (run && run.identityDigest !== expectedIdentityDigest) {
    throw new ApiError("conflict", "The durable run identity is invalid.");
  }
  const passwordHash = run?.passwordHash ?? await hashPassword(newPassword!);
  const now = new Date();

  if (!run) {
    const candidateOwnerId = `staff_${randomBytes(12).toString("hex")}`;
    const candidate: RunDocument = {
      _id: runId,
      version: 1,
      targetFingerprint: target.fingerprint,
      catalogDigest,
      planDigest: plan.planDigest,
      status: "prepared",
      identityDigest: expectedIdentityDigest,
      username: identity.username,
      displayName: identity.displayName,
      email: identity.email,
      ownerId: candidateOwnerId,
      staffCode: null,
      passwordHash,
      mfaStep: null,
      mfaVerifiedAt: null,
      leaseHash: null,
      leaseExpiresAt: null,
      createdAt: now,
      updatedAt: now,
      expiresAt: new Date(now.getTime() + RUN_TTL_MS),
      completedAt: null,
      failedAt: null,
    };
    // Upsert is compare-and-set on _id. A concurrent creator wins; its record
    // is revalidated rather than overwritten with different credentials.
    // The equality filter supplies _id; do not attempt to update that immutable
    // field through $setOnInsert.
    const insert = Object.fromEntries(
      Object.entries(candidate).filter(([key]) => key !== "_id"),
    ) as Omit<RunDocument, "_id">;
    run = await db.collection<RunDocument>(BOOTSTRAP_RUNS_COLLECTION).findOneAndUpdate(
      { _id: runId },
      { $setOnInsert: insert },
      { upsert: true, returnDocument: "after" },
    );
    if (!run) throw new ApiError("service_unavailable", "The durable bootstrap run could not be created.");
    if (run.ownerId !== candidateOwnerId) {
      // A concurrent creator won the deterministic run ID. It is an existing
      // recovery run, not a new preparation, so the same two digest bindings
      // are mandatory rather than being bypassed by the upsert path.
      if (!suppliedPlanDigest || !suppliedOriginalPlanDigest) {
        throw new ApiError(
          "bad_request",
          "Both planDigest and originalPlanDigest are required when resuming a bootstrap run.",
        );
      }
      if (suppliedOriginalPlanDigest !== run.planDigest) {
        throw new ApiError("conflict", "The original bootstrap plan does not match this durable run.");
      }
      if (suppliedPlanDigest !== plan.planDigest) {
        throw new ApiError("conflict", "The reviewed plan is stale; refresh it before resuming.");
      }
    }
    if (
      run.targetFingerprint !== target.fingerprint ||
      run.catalogDigest !== catalogDigest ||
      run.identityDigest !== expectedIdentityDigest
    ) {
      throw new ApiError("conflict", "A different bootstrap run already exists for this target.");
    }
    assertRunNotExpired(run);
    if (run.status === "completed") {
      return completedResult(db, run);
    }
    if (typeof run.planDigest !== "string" || !/^[a-f0-9]{64}$/.test(run.planDigest)) {
      throw new ApiError("conflict", "The durable run has no valid original plan digest; manual review is required.");
    }
    if (
      !run.passwordHash ||
      (newPassword && !await verifyPassword(newPassword, run.passwordHash))
    ) {
      throw new ApiError("invalid_credentials", "The durable Owner credential could not be verified.");
    }
  }

  if (run.mfaStep !== null && mfa.step <= run.mfaStep) {
    throw new ApiError("conflict", "That MFA code was already used. Wait for the next code and try again.");
  }
  if (!run.passwordHash) throw new ApiError("conflict", "The durable Owner credential is unavailable.");

  const leaseHash = hashValue(randomBytes(32).toString("base64url"));
  const claimNow = new Date();
  let claimed: RunDocument | null = null;
  try {
    claimed = await db.collection<RunDocument>(BOOTSTRAP_RUNS_COLLECTION).findOneAndUpdate(
      {
        _id: runId,
        status: { $in: ["prepared", "running", "failed"] },
        $or: [
          { leaseHash: null },
          { leaseHash: { $exists: false } },
          { leaseExpiresAt: { $lte: claimNow } },
        ],
      },
      {
        $set: {
          status: "running",
          leaseHash,
          leaseExpiresAt: new Date(claimNow.getTime() + LEASE_TTL_MS),
          mfaStep: mfa.step,
          mfaVerifiedAt: claimNow,
          updatedAt: claimNow,
        },
      },
      { returnDocument: "after" },
    );
    if (!claimed) {
      const current = await findRun(db, runId);
      if (current?.status === "completed") {
        return completedResult(db, current);
      }
      throw new ApiError("conflict", "Another bootstrap attempt holds the run lease.");
    }

    // Re-read immediately before the first schema write. A non-blocking change
    // must not silently reuse the plan that was reviewed earlier.
    await assertTransactionSupport(db);
    const schemaPlan = await planInitialization(db, target);
    if (schemaPlan.planDigest !== plan.planDigest || schemaPlan.blockingReasons.length > 0) {
      throw new ApiError("conflict", "The database changed before initialization; refresh the plan and retry.");
    }
    await createMissingCollections(db, schemaPlan);

    // Collection creation changes the plan digest by design. Re-read it and
    // stop on any new conflict before creating only the remaining indexes.
    const indexPlan = await planInitialization(db, target);
    if (indexPlan.blockingReasons.length > 0) {
      throw new ApiError("conflict", "The database changed during initialization; no Owner was inserted.");
    }
    await assertTransactionSupport(db);
    await createMissingIndexes(db, indexPlan);

    const afterCatalog = await planInitialization(db, target);
    if (afterCatalog.blockingReasons.length > 0) {
      throw new ApiError("conflict", "The database changed during initialization; no Owner was inserted.");
    }
    return await completeOwnerTransaction(db, claimed, leaseHash);
  } catch (err) {
    await releaseRun(db, runId, leaseHash);
    if (err instanceof ApiError) throw err;
    // Never log a driver error here: it can contain database values.
    console.error(JSON.stringify({
      level: "error",
      category: "bootstrap_execution_failed",
      timestamp: new Date().toISOString(),
    }));
    throw new ApiError(
      "service_unavailable",
      "Bootstrap execution did not complete; re-read the plan before retrying.",
    );
  }
}

/** POST /api/bootstrap/execute: create or resume the durable Owner run. */
export async function executeBootstrap(req: Request): Promise<BootstrapExecutionResult> {
  assertBootstrapFeature("execution");
  assertBootstrapMutationRequest(req);
  const target = getBootstrapTarget("execution");
  requireBootstrapAccess(req, target);
  const body = await readJson(req, 8 * 1024);
  const db = await getBootstrapDb(target);
  return executeDatabase({ db, target, req, body });
}
