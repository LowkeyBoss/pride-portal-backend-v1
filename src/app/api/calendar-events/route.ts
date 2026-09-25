import { and, asc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { calendarEvents } from "@/db/schema";
import { ApiError, boolValue, dateValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:calendar");
  const url = new URL(req.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const rows = await db
    .select()
    .from(calendarEvents)
    .where(
      and(
        isNull(calendarEvents.archivedAt),
        from ? gte(calendarEvents.startsAt, new Date(from)) : sql`true`,
        to ? lte(calendarEvents.startsAt, new Date(to)) : sql`true`,
      ),
    )
    .orderBy(asc(calendarEvents.startsAt));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:calendar");
  const body = await readJson(req);
  const startsAt = dateValue(body, "startsAt");
  if (!startsAt) throw new ApiError("bad_request", "`startsAt` is required.");
  const endsAt = dateValue(body, "endsAt") ?? null;
  if (endsAt && endsAt < startsAt) throw new ApiError("bad_request", "`endsAt` must be after `startsAt`.");
  const [row] = await db
    .insert(calendarEvents)
    .values({
      id: newId("cal"),
      title: str(body, "title", { required: true, max: 200 })!,
      description: str(body, "description", { max: 5000 }) ?? "",
      kind: str(body, "kind", { max: 40 }) ?? "event",
      startsAt,
      endsAt,
      allDay: boolValue(body, "allDay") ?? false,
      location: str(body, "location", { max: 200 }) ?? null,
      teamId: str(body, "teamId") ?? null,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();
  await audit({ req, actor, action: "calendar.created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const [existing] = await db.select().from(calendarEvents).where(eq(calendarEvents.id, id));
  if (!existing || existing.archivedAt) throw new ApiError("not_found", "Event not found.");
  if (existing.createdBy !== actor.realAccount.id) requirePermission(actor, "manage:calendar");

  const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: actor.realAccount.id };
  for (const key of ["title", "description", "kind", "location"]) {
    const v = str(body, key, { max: 5000 });
    if (v !== undefined) patch[key] = v;
  }
  const startsAt = dateValue(body, "startsAt");
  if (startsAt) patch.startsAt = startsAt;
  const endsAt = dateValue(body, "endsAt");
  if (endsAt) patch.endsAt = endsAt;
  const allDay = boolValue(body, "allDay");
  if (allDay !== undefined) patch.allDay = allDay;

  const [row] = await db.update(calendarEvents).set(patch).where(eq(calendarEvents.id, id)).returning();
  await audit({ req, actor, action: "calendar.updated", severity: "low", entityId: id });
  return json(req, row);
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "delete:calendar");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const [row] = await db
    .update(calendarEvents)
    .set({ archivedAt: new Date(), updatedBy: actor.realAccount.id })
    .where(eq(calendarEvents.id, id))
    .returning();
  if (!row) throw new ApiError("not_found", "Event not found.");
  await audit({ req, actor, action: "calendar.deleted", severity: "moderate", entityId: id });
  return json(req, { ok: true });
});
