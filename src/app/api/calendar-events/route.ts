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
  const start = parseIso(body.start, "start", true) as Date;
  const end = parseIso(body.end, "end", false);
  if (end && end < start) throw new ApiError("bad_request", "`end` must not be before `start`.");
  const now = new Date();
  const row = await insertDoc<CalendarEventDoc>("calendarEvents", {
    _id: newId("cal"),
    title: requiredText(body, "title", 200),
    description: optionalText(body, "description", 5000) ?? "",
    kind: requiredText(body, "type", 80),
    startsAt: start,
    endsAt: end ?? null,
    allDay: optionalBoolean(body, "allDay") ?? false,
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

  if (action === "archive" || action === "restore") {
    requirePermission(actor, "manage:calendar");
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
  if (existing.createdBy !== actor.realAccount.id) requirePermission(actor, "manage:calendar");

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
  const start = parseIso(body.start, "start", false);
  if (start !== undefined) patch.startsAt = start;
  const end = parseIso(body.end, "end", false);
  if (end !== undefined) patch.endsAt = end;
  const allDay = optionalBoolean(body, "allDay");
  if (allDay !== undefined) patch.allDay = allDay;
  const location = nullableText(body, "location", 200);
  if (location !== undefined) patch.location = location;
  const relatedStaffId = nullableText(body, "relatedStaffId", 160);
  if (relatedStaffId !== undefined) patch.relatedStaffId = relatedStaffId;

  if (Object.keys(patch).length === 2) throw new ApiError("bad_request", "Provide at least one event field to update.");
  const nextStart = (patch.startsAt as Date | undefined) ?? existing.startsAt;
  const nextEnd = Object.prototype.hasOwnProperty.call(patch, "endsAt")
    ? patch.endsAt as Date | null
    : existing.endsAt;
  if (nextEnd && nextEnd < nextStart) throw new ApiError("bad_request", "`end` must not be before `start`.");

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

function parseIso(value: unknown, field: string, required: boolean): Date | null | undefined {
  if (value === undefined) {
    if (required) throw new ApiError("bad_request", `\`${field}\` is required.`);
    return undefined;
  }
  if (value === null && field === "end") return null;
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,9})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    throw new ApiError("bad_request", `\`${field}\` must be an ISO date string${field === "end" ? " or null" : ""}.`);
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new ApiError("bad_request", `\`${field}\` must be a valid ISO date.`);
  return date;
}

function assertOnlyFields(body: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  const unknown = Object.keys(body).find((key) => !allowed.has(key));
  if (unknown) throw new ApiError("bad_request", `Unsupported calendar field: ${unknown}.`);
}
