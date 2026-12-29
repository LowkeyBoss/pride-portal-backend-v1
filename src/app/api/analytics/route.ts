import { collection } from "@/db";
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

  const now = Date.now();
  const last30 = new Date(now - 30 * 86400000).toISOString();
  const last90 = new Date(now - 90 * 86400000).toISOString();
  const last7 = new Date(now - 7 * 86400000).toISOString();

  const [staff, documents, training, evaluations, submissions, suggestions] = await Promise.all([
    collection("staffAccounts"),
    collection("documents"),
    collection("trainingAssignments"),
    collection("evaluations"),
    collection("applicationSubmissions"),
    collection("suggestions"),
  ]);

  const [staffAgg, rankRows, docAgg, trainingAgg, evalAgg, submissionAgg, suggestionAgg] =
    await Promise.all([
      staff
        .aggregate([
          { $match: { archivedAt: null } },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              active: { $sum: { $cond: [{ $eq: ["$status", "active"] }, 1, 0] } },
              suspended: { $sum: { $cond: [{ $eq: ["$status", "suspended"] }, 1, 0] } },
              goodStanding: { $sum: { $cond: [{ $eq: ["$standing", "good"] }, 1, 0] } },
              joinedLast30: { $sum: { $cond: [{ $gt: [{ $dateFromString: { dateString: { $ifNull: ["$staffSince", "$joinedAt"] }, format: "%m-%d-%Y", onError: null, onNull: null } }, new Date(last30)] }, 1, 0] } },
            },
          },
        ])
        .toArray(),
      staff
        .aggregate([
          { $match: { archivedAt: null } },
          { $group: { _id: "$rank", count: { $sum: 1 } } },
        ])
        .toArray() as Promise<{ _id: string; count: number }[]>,
      documents
        .aggregate([
          { $match: { archivedAt: null } },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              published: { $sum: { $cond: [{ $eq: ["$status", "published"] }, 1, 0] } },
              drafts: { $sum: { $cond: [{ $eq: ["$status", "draft"] }, 1, 0] } },
            },
          },
        ])
        .toArray(),
      training
        .aggregate([
          {
            $group: {
              _id: null,
              assignments: { $sum: 1 },
              completed: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
            },
          },
        ])
        .toArray(),
      evaluations
        .aggregate([
          { $match: { archivedAt: null } },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              completedLast90: {
                $sum: { $cond: [{ $gt: ["$completedAt", last90] }, 1, 0] },
              },
              averageScore: { $avg: "$overallScore" },
            },
          },
        ])
        .toArray(),
      submissions
        .aggregate([
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              last30: { $sum: { $cond: [{ $gt: ["$createdAt", last30] }, 1, 0] } },
              accepted: { $sum: { $cond: [{ $eq: ["$status", "accepted"] }, 1, 0] } },
            },
          },
        ])
        .toArray(),
      suggestions
        .aggregate([
          { $match: { archivedAt: null } },
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              open: { $sum: { $cond: [{ $eq: ["$status", "open"] }, 1, 0] } },
              implemented: { $sum: { $cond: [{ $eq: ["$status", "implemented"] }, 1, 0] } },
            },
          },
        ])
        .toArray(),
    ]);

  let sensitiveMetrics: Record<string, unknown> | null = null;
  if (sensitive) {
    const [logins, auditLogs, records] = await Promise.all([
      collection("loginEvents"),
      collection("auditLogs"),
      collection("staffRecords"),
    ]);
    const [loginAgg, auditAgg, recordAgg] = await Promise.all([
      logins
        .aggregate([
          {
            $group: {
              _id: null,
              last7: { $sum: { $cond: [{ $gt: ["$createdAt", last7] }, 1, 0] } },
              failedLast7: {
                $sum: {
                  $cond: [
                    { $and: [{ $gt: ["$createdAt", last7] }, { $eq: ["$success", false] }] },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ])
        .toArray(),
      auditLogs
        .aggregate([
          {
            $group: {
              _id: null,
              last7: { $sum: { $cond: [{ $gt: ["$createdAt", last7] }, 1, 0] } },
              critical: { $sum: { $cond: [{ $eq: ["$severity", "critical"] }, 1, 0] } },
            },
          },
        ])
        .toArray(),
      records
        .aggregate([
          { $match: { archivedAt: null } },
          {
            $group: {
              _id: null,
              warnings: {
                $sum: { $cond: [{ $regexMatch: { input: "$type", regex: /warning$/ } }, 1, 0] } },
              last30: { $sum: { $cond: [{ $gt: ["$createdAt", last30] }, 1, 0] } },
            },
          },
        ])
        .toArray(),
    ]);
    sensitiveMetrics = {
      logins: loginAgg[0] ?? { last7: 0, failedLast7: 0 },
      audit: auditAgg[0] ?? { last7: 0, critical: 0 },
      records: recordAgg[0] ?? { warnings: 0, last30: 0 },
    };
  }

  const evalRow = (evalAgg[0] ?? {}) as { total?: number; completedLast90?: number; averageScore?: number | null };

  return json(req, {
    generatedAt: new Date().toISOString(),
    staff: {
      ...(staffAgg[0] ?? { total: 0, active: 0, suspended: 0, goodStanding: 0, joinedLast30: 0 }),
      byRank: Object.fromEntries(rankRows.map((r) => [r._id, r.count])),
    },
    documents: docAgg[0] ?? { total: 0, published: 0, drafts: 0 },
    training: trainingAgg[0] ?? { assignments: 0, completed: 0 },
    evaluations: {
      total: evalRow.total ?? 0,
      completedLast90: evalRow.completedLast90 ?? 0,
      averageScore: evalRow.averageScore == null ? null : Math.round(evalRow.averageScore),
    },
    applications: submissionAgg[0] ?? { total: 0, last30: 0, accepted: 0 },
    suggestions: suggestionAgg[0] ?? { total: 0, open: 0, implemented: 0 },
    sensitive: sensitiveMetrics,
  });
});
