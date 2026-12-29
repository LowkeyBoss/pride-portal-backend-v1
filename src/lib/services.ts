import {
  collection,
  findById,
  findMany,
  insertDoc,
  type AuditLogDoc,
  type NotificationDoc,
  type RateLimitBucketDoc,
  type StaffAccount,
  type StaffAccountDoc,
  type StaffActivityDoc,
} from "@/db";
import { ApiError, clientIp, newId } from "@/lib/http";
import type { Actor } from "@/lib/auth";
import { canActOn, isRank } from "@/lib/permissions";
import type { ClientSession } from "mongodb";

/* -------------------------------- audit ------------------------------ */

export type Severity = "info" | "low" | "moderate" | "high" | "critical";

type AuditInput = {
  req?: Request;
  actor?: Actor | null;
  actorId?: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  severity?: Severity;
  metadata?: Record<string, unknown>;
};

/** Required lifecycle audits participate in the same transaction as their write. */
export async function writeAudit(params: AuditInput, session?: ClientSession) {
  await insertDoc<AuditLogDoc>("auditLogs", {
    _id: newId("aud"),
    actorId: params.actor?.realAccount.id ?? params.actorId ?? null,
    impersonatedId: params.actor?.impersonating ? params.actor.account.id : null,
    action: params.action,
    entityType: params.entityType ?? null,
    entityId: params.entityId ?? null,
    severity: params.severity ?? "info",
    metadata: params.metadata ?? {},
    ip: params.req ? clientIp(params.req) : null,
    createdAt: new Date(),
  }, session);
}

export async function audit(params: AuditInput) {
  try {
    await writeAudit(params);
  } catch (err) {
    console.error(
      JSON.stringify({
        level: "error",
        category: "audit_write_failed",
        action: params.action,
        timestamp: new Date().toISOString(),
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}

/* ------------------------------ activity ----------------------------- */

export async function recordActivity(params: {
  staffId: string;
  kind: string;
  message: string;
  href?: string | null;
  actorId?: string | null;
  visibility?: "staff" | "private";
}) {
  try {
    await insertDoc<StaffActivityDoc>("staffActivity", {
      _id: newId("act"),
      staffId: params.staffId,
      kind: params.kind,
      message: params.message,
      href: params.href ?? null,
      actorId: params.actorId ?? null,
      visibility: params.visibility ?? "staff",
      createdAt: new Date(),
    });
  } catch (err) {
    // The feed entry is best-effort — the action it describes already
    // succeeded — but a failure is never silent: it is logged for operators.
    console.error(
      JSON.stringify({
        level: "error",
        category: "activity_write_failed",
        kind: params.kind,
        timestamp: new Date().toISOString(),
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}

/* ---------------------------- notifications -------------------------- */

/**
 * In-app notification for ONE staff member ("your request was approved", "a
 * module was assigned to you"). These rows are what GET /api/notifications
 * serves; without a producer the bell would always be empty.
 *
 * Rules: never notify someone about their OWN action; keep text short and free
 * of anything the recipient could not already see; a failed write is logged
 * (like activity) and never fails the request that triggered it — that action
 * already succeeded and must not be reported as failed because a bell icon
 * could not be updated.
 */
export async function notifyStaff(params: {
  staffId: string;
  actorId?: string | null;
  kind: string;
  title: string;
  body?: string;
  href?: string | null;
}) {
  if (params.actorId && params.actorId === params.staffId) return;
  try {
    await insertDoc<NotificationDoc>("notifications", {
      _id: newId("notif"),
      staffId: params.staffId,
      kind: params.kind,
      title: params.title.slice(0, 200),
      body: (params.body ?? "").slice(0, 500),
      href: params.href ?? null,
      readAt: null,
      createdAt: new Date(),
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        level: "error",
        category: "notification_write_failed",
        kind: params.kind,
        timestamp: new Date().toISOString(),
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}

/* ---------------------------- rate limiting -------------------------- */

/**
 * Cross-execution rate limiter backed by MongoDB (works across serverless
 * invocations, unlike an in-memory map).
 *
 * Fixed-window counter: one document per (bucket, window), incremented with a
 * single atomic findOneAndUpdate. The increment result IS the request's rank,
 * so at most `max` requests per window are ever allowed — a count-then-insert
 * check, by contrast, lets a concurrent burst (the norm on serverless, where
 * N instances race the same bucket) all observe `count < max` before any
 * insert lands and slip through together. The counter document is created
 * with a TTL `expiresAt`, so buckets clean themselves up.
 *
 * Trade-off: fixed windows permit up to 2× max across a window boundary.
 * That is standard for abuse throttling and vastly preferable to a sliding
 * log that fails open under burst.
 */
export async function rateLimit(
  bucket: string,
  max: number,
  windowMs: number,
): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
  const nowMs = Date.now();
  const windowStartMs = nowMs - (nowMs % windowMs);
  const windowEndMs = windowStartMs + windowMs;
  const col = await collection<Omit<RateLimitBucketDoc, "createdAt" | "updatedAt"> & { createdAt: string; updatedAt: string }>("rateLimitHits");
  const doc = await col.findOneAndUpdate(
    { _id: `${bucket}::${windowStartMs}` },
    {
      $inc: { count: 1 },
      $set: { updatedAt: new Date(nowMs).toISOString() },
      $setOnInsert: {
        bucket,
        createdAt: new Date(nowMs).toISOString(),
        windowStart: new Date(windowStartMs).toISOString(),
        expiresAt: new Date(windowEndMs).toISOString(),
        purgeAt: new Date(windowEndMs),
      },
    },
    { upsert: true, returnDocument: "after" },
  );
  const count = doc?.count ?? 1;
  if (count > max) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((windowEndMs - nowMs) / 1000)),
    };
  }
  return { allowed: true, remaining: max - count, retryAfterSeconds: 0 };
}

export async function enforceRateLimit(bucket: string, max: number, windowMs: number) {
  const result = await rateLimit(bucket, max, windowMs);
  if (!result.allowed) {
    throw new ApiError("rate_limited", "Too many requests. Please slow down.", {
      retryAfterSeconds: result.retryAfterSeconds,
    });
  }
  return result;
}

export function rateLimitKey(req: Request, scope: string, identity?: string) {
  return `${scope}:${identity ?? clientIp(req) ?? "unknown"}`;
}

/* ------------------------------- helpers ----------------------------- */

export async function getStaffOrThrow(id: string): Promise<StaffAccount> {
  const row = await findById<StaffAccountDoc>("staffAccounts", id);
  if (!row) throw new ApiError("not_found", "Staff account not found.");
  return row;
}

/**
 * 404 unless every given staff id belongs to a real account (archived accounts
 * still exist). Mutations that take a `staffId` call this so an invalid id can
 * never create an orphaned record.
 */
export async function assertStaffExists(...ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const rows = await findMany<StaffAccountDoc>(
    "staffAccounts",
    { _id: { $in: unique } },
    { projection: { _id: 1 } },
  );
  if (rows.length !== unique.length) throw new ApiError("not_found", "Staff account not found.");
}

/**
 * Disciplinary and evaluative records may only be created about staff the actor
 * OUTRANKS — the same hierarchy rule that governs administering an account
 * (strictly lower rank; the owner outranks everyone else). Without it a senior
 * moderator could file a final warning against an admin, or evaluate (and so
 * reset the review schedule of) themselves. 404 for an unknown staff id.
 */
export async function assertCanActOnStaff(actor: Actor, staffId: string): Promise<StaffAccount> {
  const target = await getStaffOrThrow(staffId);
  if (!isRank(target.rank) || !canActOn(actor.rank, target.rank)) {
    throw new ApiError("forbidden", "You cannot act on a staff member at or above your rank.");
  }
  return target;
}

export async function nextStaffCode(session?: ClientSession): Promise<string> {
  const col = await collection<StaffAccountDoc>("staffAccounts");
  const docs = await col
    .find({}, { projection: { staffCode: 1 }, ...(session ? { session } : {}) })
    .sort({ staffCode: -1 })
    .limit(1)
    .toArray();
  const last = docs[0]?.staffCode ?? "PH-0000";
  const n = Number(last.replace("PH-", "")) || 0;
  return `PH-${String(n + 1).padStart(4, "0")}`;
}

export async function staffByUsername(username: string): Promise<StaffAccount | null> {
  const rows = await findMany<StaffAccountDoc>("staffAccounts", { username });
  return rows[0] ?? null;
}
