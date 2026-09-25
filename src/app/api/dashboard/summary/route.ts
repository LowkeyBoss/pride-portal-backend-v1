import {
  collection,
  findMany,
  type AnnouncementDoc,
  type CalendarEventDoc,
  type StaffAccountDoc,
  type StaffActivityDoc,
  type TrainingAssignmentDoc,
  type TrainingModuleDoc,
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

function upcomingBirthdays(rows: { birthday: string | null }[]) {
  const today = new Date();
  const mmdd = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  const start = mmdd(today);
  const end = mmdd(new Date(today.getTime() + 30 * 86400000));
  return rows.filter((r) => {
    if (!r.birthday) return false;
    return start <= end ? r.birthday >= start && r.birthday <= end : r.birthday >= start || r.birthday <= end;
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
          byStanding,
          upcomingBirthdays: upcomingBirthdays(rows)
            .slice(0, 10)
            .map((r) => publicStaff(r as (typeof rows)[number])),
        };
      }),
      panel("evaluations", async () => {
        const col = await collection("evaluations");
        const rows = (await col
          .aggregate([
            { $match: { archivedAt: null } },
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                completed: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } },
                draft: { $sum: { $cond: [{ $eq: ["$status", "draft"] }, 1, 0] } },
              },
            },
          ])
          .toArray()) as { total: number; completed: number; draft: number }[];
        return rows[0] ?? { total: 0, completed: 0, draft: 0 };
      }),
      panel("training", async () => {
        const [assignments, modules] = await Promise.all([
          findMany<TrainingAssignmentDoc>("trainingAssignments", {}),
          findMany<TrainingModuleDoc>("trainingModules", {}),
        ]);
        const requiredById = new Map(modules.filter((m) => m.required).map((m) => [m.id, true]));
        const required = assignments.filter((a) => requiredById.has(a.moduleId));
        const completed = required.filter((r) => r.status === "completed").length;
        return {
          assignments: assignments.length,
          requiredAssigned: required.length,
          requiredCompleted: completed,
          percent: required.length ? Math.round((completed / required.length) * 100) : 0,
        };
      }),
      panel("calendar", async () =>
        findMany<CalendarEventDoc>(
          "calendarEvents",
          { archivedAt: null, startsAt: { $gte: new Date() } },
          { sort: { startsAt: 1 }, limit: 5 },
        ),
      ),
      panel("announcements", async () =>
        findMany<AnnouncementDoc>(
          "announcements",
          { archivedAt: null, status: "published" },
          { sort: { pinned: -1, createdAt: -1 }, limit: 5 },
        ),
      ),
      panel("activity", async () =>
        findMany<StaffActivityDoc>(
          "staffActivity",
          actor.permissions.has("view:staff_activity_all")
            ? {}
            : { staffId: actor.account.id },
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
