import { canonicalDate } from "./dates";
import { ApiError } from "@/lib/http";

export type CalendarEventDto = {
  id: string;
  title: string;
  type: string;
  start: string;
  end: string | null;
  allDay: boolean;
  description: string;
  location: string | null;
  relatedStaffId: string | null;
  archivedAt?: string | null;
  createdBy?: string;
};

export function calendarEventDto(row: Record<string, unknown>, includeArchivedAt = false): CalendarEventDto {
  const time = (value: unknown, field: string) => {
    if (row.allDay !== true) return iso(value, field);
    const day = canonicalDate(value);
    if (!day) throw new ApiError("bad_gateway", `Invalid all-day ${field}.`);
    return day;
  };
  const dto: CalendarEventDto = {
    id: requiredString(row.id, "id"),
    ...(typeof row.createdBy === "string" ? { createdBy: row.createdBy } : {}),
    title: requiredString(row.title, "title", true),
    type: requiredString(row.kind, "type"),
    start: time(row.startsAt, "start"),
    end: row.endsAt === null ? null : time(row.endsAt, "end"),
    allDay: requiredBoolean(row.allDay, "allDay"),
    description: requiredString(row.description, "description", true),
    location: nullableString(row.location, "location"),
    relatedStaffId: nullableString(row.relatedStaffId, "relatedStaffId"),
  };
  if (includeArchivedAt) dto.archivedAt = row.archivedAt === null ? null : iso(row.archivedAt, "archivedAt");
  return dto;
}

function requiredString(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && !value.trim())) throw invalid(field);
  return value;
}

function nullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalid(field);
  return value;
}

function requiredBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw invalid(field);
  return value;
}

function iso(value: unknown, field: string): string {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) throw invalid(field);
  return date.toISOString();
}

function invalid(field: string): ApiError {
  return new ApiError("bad_gateway", `The calendar service returned an invalid ${field}.`);
}
