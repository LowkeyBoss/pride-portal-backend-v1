import { canonicalDate } from "@/lib/dates";
import {
  findMany,
  type StaffAccount,
  type StaffActivity,
  type StaffActivityDoc,
  type StaffHistoryDoc,
  type StaffRecordDoc,
  type StaffRequestDoc,
  type TrainingModule,
  type TrainingModuleDoc,
  type TrainingProgressDoc,
  type TrainingTrack,
  type TrainingTrackDoc,
} from "@/db";
import { fullStaff, publicStaff, type Actor } from "@/lib/auth";

/**
 * Measured-metric sources.
 *
 * Every number in StaffMember.statistics is the result of a real query over
 * persisted data. There are NO default-fill zeros: when the backing events do
 * not exist the query measures zero, which is a measurement of an empty
 * source, not a stand-in for unknown data.
 *
 * Discord-sourced metrics (messages, voice, reports) are keyed off staff
 * activity kinds. The portal does not yet ingest Discord events, so those
 * queries legitimately measure 0 today; when a Discord bridge starts writing
 * `staffActivity` rows with these kinds the metrics begin counting WITHOUT any
 * code change. The kind sets below are the documented contract for that bridge
 * (voice rows additionally carry a numeric `minutes` field).
 */
const REPORT_ACTIVITY_KINDS = ["report", "report_handled", "moderation_report"];
const MESSAGE_ACTIVITY_KINDS = ["message", "discord_message", "chat_message"];
const VOICE_ACTIVITY_KINDS = ["voice", "discord_voice", "voice_session"];

const THIRTY_DAYS_MS = 30 * 86400000;
const EIGHT_WEEKS_MS = 8 * 7 * 86400000;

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
  const [progressRows, tracks, modules, history, activity, records, resolvedRequests, submittedRequests] =
    await Promise.all([
      findMany<TrainingProgressDoc>("trainingProgress", { staffId: { $in: ids } }),
      findMany<TrainingTrackDoc>("trainingTracks", { archivedAt: null }),
      findMany<TrainingModuleDoc>("trainingModules", { archivedAt: null }),
      findMany<StaffHistoryDoc>("staffHistory", { staffId: { $in: ids }, kind: "standing" }),
      findMany<StaffActivityDoc>("staffActivity", {
        actorId: { $in: ids },
        createdAt: { $gte: new Date(now - EIGHT_WEEKS_MS) },
      }),
      findMany<StaffRecordDoc>("staffRecords", {
        createdBy: { $in: ids },
        archivedAt: null,
        visibility: "staff",
      }),
      findMany<StaffRequestDoc>("requests", {
        resolvedBy: { $in: ids },
        resolvedAt: { $ne: null },
      }),
      findMany<StaffRequestDoc>("requests", { staffId: { $in: ids } }, { projection: { staffId: 1 } }),
    ]);

  const publishedTracks = tracks.filter((track) => track.status === "published");
  const publishedModules = modules.filter(
    (module) =>
      module.status === "published" && module.trackId !== null && publishedTracks.some((track) => track.id === module.trackId),
  );
  const progressByStaff = groupBy(progressRows, (item) => item.staffId);
  const historyByStaff = groupBy(history, (item) => item.staffId);
  const activityByActor = groupBy(activity, (item) => item.actorId ?? "");
  const recordsByCreator = groupBy(records, (item) => item.createdBy ?? "");
  const requestsBySubmitter = groupBy(submittedRequests, item => item.staffId);
  const requestsByResolver = groupBy(resolvedRequests, (item) => item.resolvedBy ?? "");

  return accounts.map((account) => {
    const staffProgress = progressByStaff.get(account.id) ?? [];
    const completedModules = new Set(
      staffProgress.filter((item) => item.status === "completed").map((item) => item.moduleId),
    );
    const requiredModules = publishedModules.filter((module) =>
      moduleRequiredFor(module, account, publishedTracks),
    );
    const requiredTotal = requiredModules.length;
    const completedTotal = requiredModules.filter((module) => completedModules.has(module.id)).length;
    // Percentage of this member's required (published) training that is
    // complete. A member with no required modules has nothing outstanding —
    // vacuously 100% — never a stand-in zero for unknown data.
    const trainingProgress = requiredTotal
      ? Math.round((completedTotal / requiredTotal) * 100)
      : 100;

    const staffActivity = activityByActor.get(account.id) ?? [];
    const staffRecords = recordsByCreator.get(account.id) ?? [];
    const staffRequests = requestsByResolver.get(account.id) ?? [];
    const recentActivity = staffActivity.filter(
      (item) => new Date(item.createdAt).getTime() >= now - THIRTY_DAYS_MS,
    );

    const activityTrend = Array.from({ length: 8 }, (_, index) => {
      const start = now - (8 - index) * 7 * 86400000;
      const end = start + 7 * 86400000;
      return staffActivity.filter((item) => {
        const at = new Date(item.createdAt).getTime();
        return at >= start && at < end;
      }).length;
    });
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

    // Measured metrics. Each is a real aggregation over its documented source;
    // an empty source measures zero.
    const reportsHandled = staffActivity.filter((item) =>
      REPORT_ACTIVITY_KINDS.includes(item.kind),
    ).length;
    const messages30d = recentActivity.filter((item) =>
      MESSAGE_ACTIVITY_KINDS.includes(item.kind),
    ).length;
    const voiceMinutes = recentActivity
      .filter((item) => VOICE_ACTIVITY_KINDS.includes(item.kind))
      .reduce((sum, item) => {
        const minutes = (item as StaffActivity & { minutes?: unknown }).minutes;
        return sum + (typeof minutes === "number" && Number.isFinite(minutes) ? minutes : 0);
      }, 0);
    const voiceHours30d = Math.round((voiceMinutes / 60) * 100) / 100;
    const responseMinutes = staffRequests
      .map((request) => {
        const created = new Date(request.createdAt).getTime();
        const resolved = request.resolvedAt ? new Date(request.resolvedAt).getTime() : NaN;
        return Number.isFinite(created) && Number.isFinite(resolved)
          ? Math.max(0, (resolved - created) / 60000)
          : null;
      })
      .filter((v): v is number => v !== null);
    const avgResponseMinutes = responseMinutes.length
      ? Math.round((responseMinutes.reduce((sum, v) => sum + v, 0) / responseMinutes.length) * 10) / 10
      : 0;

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
          const at = item.occurredAt;
          return typeof score === "number" && Number.isFinite(score) && at && !Number.isNaN(at.getTime())
            ? [{ date: at, score }]
            : [];
        });
    const base = fullStaff(account, options);
    return {
      ...base,
      trainingProgress,
      standingHistory: standingHistory.map((entry) => ({
        date: entry.date.toISOString(),
        score: entry.score,
      })),
      statistics: {
        reportsHandled,
        ticketsHandled: staffRequests.length,
        ticketsSubmitted: requestsBySubmitter.get(account.id)?.length ?? 0,
        moderations: actionMix.warnings + actionMix.mutes + actionMix.kicks + actionMix.bans,
        messages30d,
        voiceHours30d,
        activityScore: recentActivity.length,
        activityTrend,
        actionMix,
        avgResponseMinutes,
        hourly,
      },
    };
  });
}

export async function staffProfile(account: StaffAccount, options: StaffProjectionOptions = {}) {
  const [result] = await staffProfiles([account], options);
  return result;
}

/** Do not load or disclose profile, settings, training or activity while gated. */
export async function sessionIdentity(account: StaffAccount) {
  if (!account.mustChangePassword) {
    return staffProfile(account, { includePrivate: true, includeContact: true });
  }
  return {
    id: account.id,
    rank: account.rank,
    accountStatus: account.status,
    tokenVersion: account.tokenVersion,
    mustChangePassword: true,
  };
}

/** A published module is required for members its published track applies to. */
function moduleRequiredFor(
  module: TrainingModule,
  account: StaffAccount,
  publishedTracks: TrainingTrack[],
): boolean {
  const track = publishedTracks.find((candidate) => candidate.id === module.trackId);
  if (!track) return false;
  if (track.eligibleStaffIds?.includes(account.id)) return true;
  if (track.requirement?.kind === "rank") return track.requirement.role === account.rank;
  return true;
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

/** Build from allowlists. Directory membership, a full profile, private data,
 * contact, notes, performance and birthdays are independent grants. */
export async function visibleStaff(actor: Actor, rows: StaffAccount[], directory = false) {
  const can = (key: string) => actor.permissions.has(key);
  const owner = actor.rank === "owner" && !actor.impersonating && !actor.invalidImpersonation;
  const rich = can("view:staff_profile") || !directory;
  const full = rich ? await staffProfiles(rows, { includePrivate: true, includeContact: true }) : [];
  return rows.map((row, index) => {
    const self = row.id === actor.realAccount.id && !actor.impersonating;
    const profile = full[index];
    if (self && !directory) return { ...profile, bio: row.bio };
    const birthday = owner || self || (can("view:birthdays") && row.birthdayVisible === true);
    const basic = publicStaff(row);
    const value: Record<string, unknown> = { ...basic };
    if (profile && can("view:staff_profile")) Object.assign(value, {
      bio: row.bio, banner: row.bannerUrl, avatarUrl: row.avatarUrl, bannerUrl: row.bannerUrl,
      staffSince: profile.staffSince, joinedAt: profile.staffSince, createdAt: profile.createdAt,
      updatedAt: profile.updatedAt, mentorId: profile.mentorId,
    });
    if (birthday && canonicalDate(row.birthday)) Object.assign(value, {
      birthday: row.birthday, birthdayVisible: row.birthdayVisible === true, birthYear: Number(row.birthday!.slice(-4)),
    });
    if (can("view:staff_contact")) Object.assign(value, {
      email: row.email ?? "", discordUsername: row.discordUsername, discordId: row.discordId,
    });
    if (can("view:staff_private")) Object.assign(value, {
      timezone: row.timezone, username: row.username, lastActiveAt: row.lastActiveAt,
      accountStatus: row.status, account: { status: row.status, statusSince: row.statusSince },
    });
    if (profile && can("view:staff_private")) Object.assign(value, {
      standing: profile.standing, standingScore: profile.standingScore, standingHistory: profile.standingHistory,
      statistics: profile.statistics, trainingProgress: profile.trainingProgress,
    });
    if (can("view:staff_notes")) Object.assign(value, {
      standingNotes: row.standingNotes ?? null, standingReason: row.standingReason,
      staffStatusReason: row.staffStatusReason ?? null,
      ...(row.status !== "terminated" || owner ? { statusReason: row.statusReason ?? null } : {}),
    });
    return value;
  });
}
