import {
  findMany,
  type StaffAccount,
  type StaffActivityDoc,
  type StaffHistoryDoc,
  type StaffRecordDoc,
  type TrainingAssignmentDoc,
  type TrainingModuleDoc,
} from "@/db";
import { publicStaff } from "@/lib/auth";

export type StaffProjectionOptions = { includePrivate?: boolean; includeContact?: boolean };

/**
 * Build the complete frontend StaffMember DTO from persisted staff data.
 * Fields sourced from other collections are bulk-loaded so GET /staff remains
 * bounded to a small fixed number of queries rather than N+1 requests.
 */
export async function staffProfiles(
  accounts: StaffAccount[],
  options: StaffProjectionOptions = {},
) {
  if (!accounts.length) return [];
  const ids = accounts.map((account) => account.id);
  const now = Date.now();
  const [assignments, modules, history, activity, records] = await Promise.all([
    findMany<TrainingAssignmentDoc>("trainingAssignments", { staffId: { $in: ids } }),
    findMany<TrainingModuleDoc>("trainingModules", { archivedAt: null }),
    findMany<StaffHistoryDoc>("staffHistory", { staffId: { $in: ids }, kind: "standing" }),
    findMany<StaffActivityDoc>("staffActivity", {
      actorId: { $in: ids },
      createdAt: { $gte: new Date(now - 8 * 7 * 86400000) },
    }),
    findMany<StaffRecordDoc>("staffRecords", {
      createdBy: { $in: ids },
      archivedAt: null,
      visibility: "staff",
    }),
  ]);
  const requiredModuleIds = new Set(
    modules.filter((module) => module.required).map((module) => module.id),
  );
  const assignmentsByStaff = groupBy(assignments, (item) => item.staffId);
  const historyByStaff = groupBy(history, (item) => item.staffId);
  const activityByActor = groupBy(activity, (item) => item.actorId ?? "");
  const recordsByCreator = groupBy(records, (item) => item.createdBy ?? "");

  return accounts.map((account) => {
    const staffAssignments = assignmentsByStaff.get(account.id) ?? [];
    const completedRequired = new Set(
      staffAssignments
        .filter((item) => item.status === "completed" && requiredModuleIds.has(item.moduleId))
        .map((item) => item.moduleId),
    ).size;
    const trainingProgress = requiredModuleIds.size
      ? Math.round((completedRequired / requiredModuleIds.size) * 100)
      : 0;
    const staffActivity = activityByActor.get(account.id) ?? [];
    const staffRecords = recordsByCreator.get(account.id) ?? [];
    const nowDate = new Date(now);
    const activityTrend = Array.from({ length: 8 }, (_, index) => {
      const start = now - (8 - index) * 7 * 86400000;
      const end = start + 7 * 86400000;
      return staffActivity.filter((item) => {
        const at = new Date(item.createdAt).getTime();
        return at >= start && at < end;
      }).length;
    });
    const recentActivity = staffActivity.filter(
      (item) => new Date(item.createdAt).getTime() >= now - 30 * 86400000,
    );
    const hourly = Array<number>(24).fill(0);
    for (const item of recentActivity) {
      const at = new Date(item.createdAt);
      if (!Number.isNaN(at.getTime())) hourly[at.getUTCHours()] += 1;
    }
    const actionMix = {
      warnings: staffRecords.filter((record) => /warning$/i.test(record.type)).length,
      mutes: staffRecords.filter((record) => /mute$/i.test(record.type)).length,
      kicks: staffRecords.filter((record) => /kick$/i.test(record.type)).length,
      bans: staffRecords.filter((record) => /ban$/i.test(record.type)).length,
    };
    const rawHistory = historyByStaff.get(account.id) ?? [];
    const storedStandingHistory = (account as StaffAccount & {
      standingHistory?: { date: Date | string; score: number }[];
    }).standingHistory;
    const standingHistory = storedStandingHistory?.length
      ? storedStandingHistory.flatMap((entry) => {
          const at = new Date(entry.date);
          return Number.isFinite(entry.score) && !Number.isNaN(at.getTime())
            ? [{ date: at, score: entry.score }]
            : [];
        })
      : rawHistory.flatMap((item) => {
          const score = (item as typeof item & { score?: unknown }).score;
          const at = new Date(item.occurredAt);
          return typeof score === "number" && Number.isFinite(score) && !Number.isNaN(at.getTime())
            ? [{ date: at, score }]
            : [];
        });
    const base = publicStaff(account, options);
    const persistedStats = account.statistics;
    const dataUnavailable = ((base.statistics as typeof base.statistics & { dataUnavailable?: string[] }).dataUnavailable ?? [])
      .filter((metric) => ["reportsHandled", "ticketsHandled", "messages30d", "voiceHours30d", "avgResponseMinutes"].includes(metric));
    return {
      ...base,
      trainingProgress,
      trainingProgressDataUnavailable: requiredModuleIds.size === 0,
      standingHistory: standingHistory.map((entry) => ({
        date: entry.date.toISOString(),
        score: entry.score,
      })),
      statistics: {
        ...base.statistics,
        ...(persistedStats ?? {}),
        moderations: actionMix.warnings + actionMix.mutes + actionMix.kicks + actionMix.bans,
        activityScore: recentActivity.length,
        activityTrend,
        actionMix,
        hourly,
        // These metrics have no backing event collection in this repository.
        // Keep DTO-required numeric fields finite, while explicitly disclosing
        // that the zero is untracked rather than measured activity.
        dataUnavailable,
      },
    };
  });
}

export async function staffProfile(account: StaffAccount, options: StaffProjectionOptions = {}) {
  const [result] = await staffProfiles([account], options);
  return result;
}

function groupBy<T>(values: T[], keyOf: (value: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = map.get(key) ?? [];
    group.push(value);
    map.set(key, group);
  }
  return map;
}
