import { isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  applicationSubmissions,
  auditLogs,
  documents,
  evaluations,
  loginEvents,
  staffAccounts,
  staffRecords,
  suggestions,
  trainingAssignments,
} from "@/db/schema";
import { json } from "@/lib/http";
import { route } from "@/lib/route";
import { requireActor, requirePermission } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:analytics");
  const sensitive = actor.permissions.has("view:analytics_sensitive");

  const [staffAgg] = await db
    .select({
      total: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter (where status = 'active')::int`,
      suspended: sql<number>`count(*) filter (where status = 'suspended')::int`,
      goodStanding: sql<number>`count(*) filter (where standing = 'good')::int`,
      joinedLast30: sql<number>`count(*) filter (where joined_at > now() - interval '30 days')::int`,
    })
    .from(staffAccounts)
    .where(isNull(staffAccounts.archivedAt));

  const rankRows = await db
    .select({ rank: staffAccounts.rank, count: sql<number>`count(*)::int` })
    .from(staffAccounts)
    .where(isNull(staffAccounts.archivedAt))
    .groupBy(staffAccounts.rank);

  const [docAgg] = await db
    .select({
      total: sql<number>`count(*)::int`,
      published: sql<number>`count(*) filter (where status = 'published')::int`,
      drafts: sql<number>`count(*) filter (where status = 'draft')::int`,
    })
    .from(documents)
    .where(isNull(documents.archivedAt));

  const [trainingAgg] = await db
    .select({
      assignments: sql<number>`count(*)::int`,
      completed: sql<number>`count(*) filter (where status = 'completed')::int`,
    })
    .from(trainingAssignments);

  const [evalAgg] = await db
    .select({
      total: sql<number>`count(*)::int`,
      completedLast90: sql<number>`count(*) filter (where completed_at > now() - interval '90 days')::int`,
      averageScore: sql<number | null>`round(avg(score))::int`,
    })
    .from(evaluations)
    .where(isNull(evaluations.archivedAt));

  const [submissionAgg] = await db
    .select({
      total: sql<number>`count(*)::int`,
      last30: sql<number>`count(*) filter (where created_at > now() - interval '30 days')::int`,
      accepted: sql<number>`count(*) filter (where status = 'accepted')::int`,
    })
    .from(applicationSubmissions);

  const [suggestionAgg] = await db
    .select({
      total: sql<number>`count(*)::int`,
      open: sql<number>`count(*) filter (where status = 'open')::int`,
      implemented: sql<number>`count(*) filter (where status = 'implemented')::int`,
    })
    .from(suggestions)
    .where(isNull(suggestions.archivedAt));

  let sensitiveMetrics: Record<string, unknown> | null = null;
  if (sensitive) {
    const [loginAgg] = await db
      .select({
        last7: sql<number>`count(*) filter (where created_at > now() - interval '7 days')::int`,
        failedLast7: sql<number>`count(*) filter (where created_at > now() - interval '7 days' and success = false)::int`,
      })
      .from(loginEvents);
    const [auditAgg] = await db
      .select({
        last7: sql<number>`count(*) filter (where created_at > now() - interval '7 days')::int`,
        critical: sql<number>`count(*) filter (where severity = 'critical')::int`,
      })
      .from(auditLogs);
    const [recordAgg] = await db
      .select({
        warnings: sql<number>`count(*) filter (where type like '%warning')::int`,
        last30: sql<number>`count(*) filter (where created_at > now() - interval '30 days')::int`,
      })
      .from(staffRecords)
      .where(isNull(staffRecords.archivedAt));
    sensitiveMetrics = { logins: loginAgg, audit: auditAgg, records: recordAgg };
  }

  return json(req, {
    generatedAt: new Date().toISOString(),
    staff: { ...staffAgg, byRank: Object.fromEntries(rankRows.map((r) => [r.rank, r.count])) },
    documents: docAgg,
    training: trainingAgg,
    evaluations: evalAgg,
    applications: submissionAgg,
    suggestions: suggestionAgg,
    sensitive: sensitiveMetrics,
  });
});
