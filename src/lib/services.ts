import { and, desc, eq, gte, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs, staffActivity, authRateLimitHits, staffAccounts } from "@/db/schema";
import { ApiError, clientIp, newId } from "@/lib/http";
import type { Actor } from "@/lib/auth";

/* -------------------------------- audit ------------------------------ */

export type Severity = "info" | "low" | "moderate" | "high" | "critical";

export async function audit(params: {
  req?: Request;
  actor?: Actor | null;
  actorId?: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  severity?: Severity;
  metadata?: Record<string, unknown>;
}) {
  try {
    await db.insert(auditLogs).values({
      id: newId("aud"),
      actorId: params.actor?.realAccount.id ?? params.actorId ?? null,
      impersonatedId: params.actor?.impersonating ? params.actor.account.id : null,
      action: params.action,
      entityType: params.entityType ?? null,
      entityId: params.entityId ?? null,
      severity: params.severity ?? "info",
      metadata: params.metadata ?? {},
      ip: params.req ? clientIp(params.req) : null,
    });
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
    await db.insert(staffActivity).values({
      id: newId("act"),
      staffId: params.staffId,
      kind: params.kind,
      message: params.message,
      href: params.href ?? null,
      actorId: params.actorId ?? null,
      visibility: params.visibility ?? "staff",
    });
  } catch {
    /* activity is best-effort */
  }
}

/* ---------------------------- rate limiting -------------------------- */

/**
 * Cross-execution rate limiter backed by PostgreSQL.
 * Uses a transaction-scoped advisory lock keyed by the bucket so concurrent
 * serverless executions serialise on the same counter.
 */
export async function rateLimit(
  bucket: string,
  max: number,
  windowMs: number,
): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
  const lockKey = hashKey(bucket);
  const since = new Date(Date.now() - windowMs);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${lockKey})`);
    await tx.delete(authRateLimitHits).where(lt(authRateLimitHits.createdAt, since));
    const rows = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(authRateLimitHits)
      .where(and(eq(authRateLimitHits.bucket, bucket), gte(authRateLimitHits.createdAt, since)));
    const count = rows[0]?.count ?? 0;
    if (count >= max) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(windowMs / 1000),
      };
    }
    await tx.insert(authRateLimitHits).values({ id: newId("rl"), bucket });
    return { allowed: true, remaining: max - count - 1, retryAfterSeconds: 0 };
  });
}

export async function enforceRateLimit(bucket: string, max: number, windowMs: number) {
  const result = await rateLimit(bucket, max, windowMs);
  if (!result.allowed) {
    throw new ApiError("rate_limited", "Too many requests. Please slow down.");
  }
}

export function rateLimitKey(req: Request, scope: string, identity?: string) {
  return `${scope}:${identity ?? clientIp(req) ?? "unknown"}`;
}

function hashKey(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}

/* ------------------------------- helpers ----------------------------- */

export async function getStaffOrThrow(id: string) {
  const [row] = await db.select().from(staffAccounts).where(eq(staffAccounts.id, id));
  if (!row) throw new ApiError("not_found", "Staff account not found.");
  return row;
}

export async function nextStaffCode(): Promise<string> {
  const rows = await db
    .select({ code: staffAccounts.staffCode })
    .from(staffAccounts)
    .orderBy(desc(staffAccounts.staffCode))
    .limit(1);
  const last = rows[0]?.code ?? "PH-0000";
  const n = Number(last.replace("PH-", "")) || 0;
  return `PH-${String(n + 1).padStart(4, "0")}`;
}

export { or };
