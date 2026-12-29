import { calendarDay } from "@/lib/http";
import { parseInstant, temporalKey } from "@/lib/dates";
import {
  deleteOneDoc,
  findById,
  findMany,
  insertDoc,
  updateById,
  type CalendarEventDoc,
} from "@/db";
import type { Filter } from "mongodb";
import { ApiError, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";
import { calendarEventDto } from "@/lib/calendar-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PATCH_FIELDS = new Set([
  "id", "action", "title", "type", "description", "start", "end", "allDay", "location", "relatedStaffId",
]);

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:calendar");
  const scope = new URL(req.url).searchParams.get("scope");
  if (scope !== null && scope !== "manage") throw new ApiError("bad_request", "`scope` must be manage when provided.");
  const manage = scope === "manage";
  if (manage) requirePermission(actor, "manage:calendar");

  const filter: Filter<CalendarEventDoc> = manage ? {} : { archivedAt: null };
  const rows = await findMany<CalendarEventDoc>("calendarEvents", filter, { sort: { startsAt: 1, _id: 1 } });
  rows.sort((a,b) => temporalKey(a.startsAt).localeCompare(temporalKey(b.startsAt)) || a.id.localeCompare(b.id));
  try {
    return json(req, { events: rows.map((row) => calendarEventDto(row as unknown as Record<string, unknown>, manage)) });
  } catch (error) {
    if (error instanceof ApiError && error.code === "bad_gateway") throw error;
    throw new ApiError("bad_gateway", "The calendar service returned an invalid event list.");
  }
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:calendar");
  const body = await readJson<Record<string, unknown>>(req);
  assertOnlyFields(body, new Set([
    "title", "type", "description", "start", "end", "allDay", "location", "relatedStaffId",
  ]));
  const allDay = optionalBoolean(body, "allDay") ?? false;
  const start = eventTime(body.start, "start", allDay);
  const end = body.end == null ? null : eventTime(body.end, "end", allDay);
  if (end && temporalKey(end) < temporalKey(start)) throw new ApiError("bad_request", "`end` must not be before `start`.");
  const now = new Date();
  const row = await insertDoc<CalendarEventDoc>("calendarEvents", {
    _id: newId("cal"),
    title: requiredText(body, "title", 200),
    description: optionalText(body, "description", 5000) ?? "",
    kind: requiredText(body, "type", 80),
    startsAt: start,
    endsAt: end ?? null,
    allDay,
    location: nullableText(body, "location", 200) ?? null,
    teamId: null,
    relatedStaffId: nullableText(body, "relatedStaffId", 160) ?? null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "calendar.created", severity: "low", entityId: row.id });
  return json(req, { event: calendarEventDto(row as unknown as Record<string, unknown>) }, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const body = await readJson<Record<string, unknown>>(req);
  assertOnlyFields(body, PATCH_FIELDS);
  const id = str(body, "id", { required: true, max: 160 })!;
  const action = body.action;
  if (action !== undefined && action !== "archive" && action !== "restore") {
    throw new ApiError("bad_request", "`action` must be archive or restore.");
  }
  if (action !== undefined && Object.keys(body).some((key) => key !== "id" && key !== "action")) {
    throw new ApiError("bad_request", "Archive/restore actions accept only `id` and `action`.");
  }
  const existing = await findById<CalendarEventDoc>("calendarEvents", id);
  if (!existing) throw new ApiError("not_found", "Event not found.");

  const own = existing.createdBy === actor.realAccount.id && !actor.impersonating && actor.permissions.has("create:calendar");
  if (!own || action === "restore") requirePermission(actor, "manage:calendar");
  if (action === "archive" || action === "restore") {
    if (action === "archive" && existing.archivedAt) throw new ApiError("conflict", "Event already archived.");
    const row = await updateById("calendarEvents", id, {
      archivedAt: action === "archive" ? new Date() : null,
      updatedAt: new Date(),
      updatedBy: actor.realAccount.id,
    });
    if (!row) throw new ApiError("not_found", "Event not found.");
    await audit({ req, actor, action: `calendar.${action}d`, severity: "low", entityId: id });
    return json(req, { event: calendarEventDto(row as unknown as Record<string, unknown>, true) });
  }

  if (existing.archivedAt) throw new ApiError("not_found", "Event not found.");

  const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: actor.realAccount.id };
  const title = optionalText(body, "title", 200);
  if (title !== undefined) {
    if (!title) throw new ApiError("bad_request", "`title` must not be empty.");
    patch.title = title;
  }
  const type = optionalText(body, "type", 80);
  if (type !== undefined) {
    if (!type) throw new ApiError("bad_request", "`type` must not be empty.");
    patch.kind = type;
  }
  const description = optionalText(body, "description", 5000);
  if (description !== undefined) patch.description = description;
  const allDay = optionalBoolean(body, "allDay") ?? existing.allDay;
  if (allDay !== existing.allDay && (body.start === undefined || (existing.endsAt && body.end === undefined))) {
    throw new ApiError("bad_request", "Supply the new start and end when changing event precision.");
  }
  if (body.start !== undefined) patch.startsAt = eventTime(body.start, "start", allDay);
  if (body.end !== undefined) patch.endsAt = body.end === null ? null : eventTime(body.end, "end", allDay);
  if (body.allDay !== undefined) patch.allDay = allDay;
  const location = nullableText(body, "location", 200);
  if (location !== undefined) patch.location = location;
  const relatedStaffId = nullableText(body, "relatedStaffId", 160);
  if (relatedStaffId !== undefined) patch.relatedStaffId = relatedStaffId;

  if (Object.keys(patch).length === 2) throw new ApiError("bad_request", "Provide at least one event field to update.");
  const nextStart = (patch.startsAt as Date | string | undefined) ?? existing.startsAt;
  const nextEnd = Object.prototype.hasOwnProperty.call(patch, "endsAt")
    ? patch.endsAt as Date | string | null
    : existing.endsAt;
  if (nextEnd && temporalKey(nextEnd) < temporalKey(nextStart)) throw new ApiError("bad_request", "`end` must not be before `start`.");

  const row = await updateById("calendarEvents", id, patch);
  if (!row) throw new ApiError("not_found", "Event not found.");
  await audit({ req, actor, action: "calendar.updated", severity: "low", entityId: id });
  return json(req, { event: calendarEventDto(row as unknown as Record<string, unknown>) });
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "delete:calendar");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const deleted = await deleteOneDoc<CalendarEventDoc>("calendarEvents", { _id: id });
  if (!deleted) throw new ApiError("not_found", "Event not found.");
  await audit({ req, actor, action: "calendar.deleted", severity: "moderate", entityId: id });
  return json(req, { ok: true });
});

function optionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
  if (body[key] === undefined) return undefined;
  if (typeof body[key] !== "boolean") throw new ApiError("bad_request", `\`${key}\` must be a boolean.`);
  return body[key] as boolean;
}

function requiredText(body: Record<string, unknown>, key: string, max: number): string {
  const value = body[key];
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new ApiError("bad_request", `\`${key}\` must be a non-empty string of at most ${max} characters.`);
  }
  return value.trim();
}

function optionalText(body: Record<string, unknown>, key: string, max: number): string | undefined {
  if (body[key] === undefined) return undefined;
  if (typeof body[key] !== "string" || body[key].length > max) {
    throw new ApiError("bad_request", `\`${key}\` must be a string of at most ${max} characters.`);
  }
  return (body[key] as string).trim();
}

function nullableText(body: Record<string, unknown>, key: string, max: number): string | null | undefined {
  if (body[key] === undefined) return undefined;
  if (body[key] === null) return null;
  return optionalText(body, key, max) ?? null;
}

function eventTime(value: unknown, field: string, allDay: boolean) {
  if (allDay) return calendarDay(value, field);
  const instant = parseInstant(value);
  if (!instant) throw new ApiError("bad_request", `Invalid ${field}. Timed events require an ISO timestamp with timezone.`);
  return instant;
}

function assertOnlyFields(body: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  const unknown = Object.keys(body).find((key) => !allowed.has(key));
  if (unknown) throw new ApiError("bad_request", `Unsupported calendar field: ${unknown}.`);
}
