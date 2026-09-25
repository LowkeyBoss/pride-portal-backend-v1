import { and, asc, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  announcements,
  calendarEvents,
  evaluations,
  staffAccounts,
  staffActivity,
  trainingAssignments,
  trainingModules,
} from "@/db/schema";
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
        const rows = await db
          .select()
          .from(staffAccounts)
          .where(isNull(staffAccounts.archivedAt));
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
            .map((r) => publicStaff(r as typeof staffAccounts.$inferSelect)),
        };
      }),
      panel("evaluations", async () => {
        const [row] = await db
          .select({
            total: sql<number>`count(*)::int`,
            completed: sql<number>`count(*) filter (where status = 'completed')::int`,
            draft: sql<number>`count(*) filter (where status = 'draft')::int`,
          })
          .from(evaluations)
          .where(isNull(evaluations.archivedAt));
        return row ?? { total: 0, completed: 0, draft: 0 };
      }),
      panel("training", async () => {
        const rows = await db
          .select({ status: trainingAssignments.status, required: trainingModules.required })
          .from(trainingAssignments)
          .innerJoin(trainingModules, eq(trainingModules.id, trainingAssignments.moduleId));
        const required = rows.filter((r) => r.required);
        const completed = required.filter((r) => r.status === "completed").length;
        return {
          assignments: rows.length,
          requiredAssigned: required.length,
          requiredCompleted: completed,
          percent: required.length ? Math.round((completed / required.length) * 100) : 0,
        };
      }),
      panel("calendar", async () =>
        db
          .select()
          .from(calendarEvents)
          .where(and(isNull(calendarEvents.archivedAt), gte(calendarEvents.startsAt, new Date())))
          .orderBy(asc(calendarEvents.startsAt))
          .limit(5),
      ),
      panel("announcements", async () =>
        db
          .select()
          .from(announcements)
          .where(and(isNull(announcements.archivedAt), eq(announcements.status, "published")))
          .orderBy(desc(announcements.pinned), desc(announcements.createdAt))
          .limit(5),
      ),
      panel("activity", async () =>
        db
          .select()
          .from(staffActivity)
          .where(
            actor.permissions.has("view:staff_activity_all")
              ? sql`true`
              : eq(staffActivity.staffId, actor.account.id),
          )
          .orderBy(desc(staffActivity.createdAt))
          .limit(10),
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
