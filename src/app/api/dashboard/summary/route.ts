import { canonicalDate, temporalKey, dayKey, utcDay } from "@/lib/dates";
import { calendarEventDto } from "@/lib/calendar-dto";
import {
  collection,
  findMany,
  type AnnouncementDoc,
  type CalendarEventDoc,
  type StaffAccountDoc,
  type StaffActivityDoc,
  type TrainingModuleDoc,
  type TrainingProgressDoc,
  type TrainingTrackDoc,
} from "@/db";
import { json } from "@/lib/http";
import { route } from "@/lib/route";
import { publicStaff, requireActor, requirePermission, type Actor } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Each panel degrades independently: a failing panel returns null with an error flag. */
async function panel<T>(name: string, fn: () => Promise<T>) {
  try {
    return { name, ok: true as const, data: await fn() };
  } catch (err) {
    console.error(
      JSON.stringify({
        level: "warn",
        category: "dashboard_panel_failed",
        panel: name,
        timestamp: new Date().toISOString(),
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return { name, ok: false as const, data: null };
  }
}

function upcomingBirthdays<T extends { birthday: string | null; id: string }>(rows: T[]) {
  const today = new Date();
  const mmdd = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  const start = mmdd(today);
  const end = mmdd(new Date(today.getTime() + 30 * 86400000));
  return rows.filter((r) => {
    const md = canonicalDate(r.birthday)?.slice(0,5);
    return !!md && (start <= end ? md >= start && md <= end : md >= start || md <= end);
  });
}

export const GET = route(async (req: Request) => {
  const actor: Actor = await requireActor(req);
  requirePermission(actor, "view:dashboard");

  const [staffPanel, evaluationsPanel, trainingPanel, calendarPanel, announcementsPanel, activityPanel] =
    await Promise.all([
      panel("staff", async () => {
        const rows = await findMany<StaffAccountDoc>("staffAccounts", { archivedAt: null });
        const byRank: Record<string, number> = {};
        const byStanding: Record<string, number> = {};
        for (const r of rows) {
          byRank[r.rank] = (byRank[r.rank] ?? 0) + 1;
          byStanding[r.standing] = (byStanding[r.standing] ?? 0) + 1;
        }
        return {
          total: rows.length,
          active: rows.filter((r) => r.status === "active").length,
          byRank,
          ...(actor.permissions.has("view:staff_private") ? { byStanding } : {}),
          ...(actor.permissions.has("view:birthdays") && actor.permissions.has("view:staff") ? {
            upcomingBirthdays: upcomingBirthdays(rows.filter(r => r.status === "active" && (r.birthdayVisible || actor.rank === "owner" || actor.realAccount.id === r.id)))
              .slice(0, 10).map(r => ({ ...publicStaff(r), birthday: r.birthday })),
          } : {}),
        };
      }),
      panel("evaluations", async () => {
        if (!actor.permissions.has("view:evaluations")) return null;
        const col = await collection("evaluations");
        const rows = (await col
          .aggregate([
            { $match: { archivedAt: null, ...(actor.permissions.has("view:evaluations_all") ? {} : { staffId: actor.account.id }) } },
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                completed: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
                scheduled: { $sum: { $cond: [{ $eq: ["$status", "scheduled"] }, 1, 0] } },
              },
            },
          ])
          .toArray()) as { total: number; completed: number; scheduled: number }[];
        return rows[0] ?? { total: 0, completed: 0, scheduled: 0 };
      }),
      panel("training", async () => {
        if (!actor.permissions.has("view:training")) return null;
        const [progressRows, tracks, modules] = await Promise.all([
          findMany<TrainingProgressDoc>("trainingProgress", actor.permissions.has("view:training_all") ? {} : { staffId: actor.account.id }),
          findMany<TrainingTrackDoc>("trainingTracks", { archivedAt: null }),
          findMany<TrainingModuleDoc>("trainingModules", { archivedAt: null }),
        ]);
        const publishedTrackIds = new Set(
          tracks.filter((t) => t.status === "published").map((t) => t.id),
        );
        const requiredIds = new Set(
          modules
            .filter((m) => m.status === "published" && m.trackId && publishedTrackIds.has(m.trackId))
            .map((m) => m.id),
        );
        const required = progressRows.filter((row) => requiredIds.has(row.moduleId));
        const completed = required.filter((row) => row.status === "completed").length;
        return {
          progressRecords: progressRows.length,
          required: required.length,
          requiredCompleted: completed,
          percent: required.length ? Math.round((completed / required.length) * 100) : 100,
        };
      }),
      panel("calendar", async () => {
        if (!actor.permissions.has("view:calendar")) return [];
        const rows = await findMany<CalendarEventDoc>("calendarEvents", { archivedAt: null });
        const now = new Date();
        return rows.filter(row => temporalKey(row.startsAt) >= (row.allDay ? dayKey(utcDay(now)) : now.toISOString()))
          .sort((a,b) => temporalKey(a.startsAt).localeCompare(temporalKey(b.startsAt)))
          .slice(0,5).map(row => calendarEventDto(row));
      }),
      panel("announcements", async () => !actor.permissions.has("view:announcements") ? [] :
        findMany<AnnouncementDoc>(
          "announcements",
          { archivedAt: null, status: "published" },
          { sort: { pinned: -1, createdAt: -1 }, limit: 5 },
        ),
      ),
      panel("activity", async () => !actor.permissions.has("view:staff_activity") ? [] :
        findMany<StaffActivityDoc>(
          "staffActivity",
          { visibility: "staff", ...(actor.permissions.has("view:staff_activity_all") ? {} : { staffId: actor.account.id }),
            kind: { $ne: "staff_remove" } },
          { sort: { createdAt: -1 }, limit: 10 },
        ),
      ),
    ]);

  return json(req, {
    generatedAt: new Date().toISOString(),
    panels: {
      staff: staffPanel,
      evaluations: evaluationsPanel,
      training: trainingPanel,
      calendar: calendarPanel,
      announcements: announcementsPanel,
      activity: activityPanel,
    },
  });
});
