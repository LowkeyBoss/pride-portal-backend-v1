import { utcDay, dayKey } from "@/lib/dates";
import {
  findMany,
  updateById,
  upsertGet,
  type EvaluationScheduleDoc,
} from "@/db";
import type { Filter } from "mongodb";
import { ApiError, calendarDay, optionalDay, intValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertStaffExists, audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:evaluation_schedules");
  const due = new URL(req.url).searchParams.get("due") === "true";
  const filter: Filter<EvaluationScheduleDoc> = { archivedAt: null };
  const today = dayKey(utcDay(new Date()));
  const rows = await findMany<EvaluationScheduleDoc>("evaluationSchedules", filter);
  const items = rows.filter(row => !due || (dayKey(row.nextDueAt) && dayKey(row.nextDueAt) <= today))
    .sort((a,b) => dayKey(a.nextDueAt).localeCompare(dayKey(b.nextDueAt)) || a.id.localeCompare(b.id));
  return json(req, { items, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:evaluation_schedules");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true })!;
  const cadenceDays = intValue(body, "cadenceDays") ?? 90;
  if (cadenceDays < 7 || cadenceDays > 365) throw new ApiError("bad_request", "`cadenceDays` must be 7-365.");
  const nextDueAt = optionalDay(body.nextDueAt, "nextDueAt") ?? utcDay(new Date(Date.now() + cadenceDays * 86400000));
  const assigneeId = str(body, "assigneeId") ?? null;
  await assertStaffExists(staffId, ...(assigneeId ? [assigneeId] : []));

  const row = await upsertGet<EvaluationScheduleDoc>(
    "evaluationSchedules",
    { staffId },
    {
      cadenceDays,
      nextDueAt,
      assigneeId,
      updatedAt: new Date(),
      updatedBy: actor.realAccount.id,
      archivedAt: null,
    },
    {
      _id: newId("esch"),
      staffId,
      lastCompletedAt: null,
      createdAt: new Date(),
      createdBy: actor.realAccount.id,
    },
  );
  await audit({ req, actor, action: "evaluation_schedules.upserted", severity: "moderate", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:evaluation_schedules");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const cadenceDays = intValue(body, "cadenceDays");
  if (cadenceDays !== undefined && (cadenceDays < 7 || cadenceDays > 365)) throw new ApiError("bad_request", "`cadenceDays` must be 7-365.");
  const nextDueAt = body.nextDueAt === undefined ? undefined : calendarDay(body.nextDueAt, "nextDueAt");
  const assigneeId = str(body, "assigneeId");
  const row = await updateById("evaluationSchedules", id, {
    ...(cadenceDays ? { cadenceDays } : {}),
    ...(nextDueAt ? { nextDueAt } : {}),
    ...(assigneeId ? { assigneeId } : {}),
    updatedAt: new Date(),
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "Schedule not found.");
  await audit({ req, actor, action: "evaluation_schedules.updated", severity: "low", entityId: id });
  return json(req, row);
});
