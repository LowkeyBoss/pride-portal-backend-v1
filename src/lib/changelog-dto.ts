import { canonicalDate } from "./dates";
import { ApiError } from "@/lib/http";

export const CHANGELOG_CATEGORIES = [
  "added",
  "changed",
  "fixed",
  "improved",
  "security",
  "deprecated",
  "removed",
  "infrastructure",
] as const;
export type ChangelogCategory = (typeof CHANGELOG_CATEGORIES)[number];
export type ChangelogStatus = "draft" | "published" | "archived";

export type DevelopmentLogEntryDto = {
  id: string;
  title: string;
  category: ChangelogCategory | null;
  description: string;
  recordedAt: string | null;
  precision: "time" | "date" | null;
  version: string | null;
  build: string | null;
  author: string | null;
  source: string | null;
  status: ChangelogStatus;
  sections?: { category: ChangelogCategory; items: string[] }[];
  createdAt: string | null;
  updatedAt: string | null;
};

export function changelogDto(row: Record<string, unknown>): DevelopmentLogEntryDto {
  const dto: DevelopmentLogEntryDto = {
    id: requiredText(row.id, "id"),
    title: requiredText(row.title, "title"),
    category: category(row.category, "category"),
    description: requiredText(row.description ?? row.body, "description", true),
    recordedAt: row.precision === "date" ? canonicalDate(row.recordedAt ?? row.releasedAt) : nullableIso(row.recordedAt !== undefined ? row.recordedAt : row.releasedAt, "recordedAt"),
    precision: precision(row.precision),
    version: nullableText(row.version, "version"),
    build: nullableText(row.build, "build"),
    author: nullableText(row.author, "author"),
    source: nullableText(row.source, "source"),
    status: status(row.status, row.archivedAt),
    createdAt: nullableIso(row.createdAt, "createdAt"),
    updatedAt: nullableIso(row.updatedAt, "updatedAt"),
  };
  if (row.sections !== undefined) dto.sections = sections(row.sections);
  return dto;
}

function category(value: unknown, field: string): ChangelogCategory | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !(CHANGELOG_CATEGORIES as readonly string[]).includes(value)) {
    throw invalid(field);
  }
  return value as ChangelogCategory;
}

function precision(value: unknown): "time" | "date" | null {
  if (value === undefined || value === null) return null;
  if (value !== "time" && value !== "date") throw invalid("precision");
  return value;
}

function status(value: unknown, archivedAt: unknown): ChangelogStatus {
  if (value === undefined) return archivedAt !== null && archivedAt !== undefined ? "archived" : "published";
  if (value !== "draft" && value !== "published" && value !== "archived") throw invalid("status");
  return value;
}

function sections(value: unknown): { category: ChangelogCategory; items: string[] }[] {
  if (!Array.isArray(value)) throw invalid("sections");
  return value.map((section) => {
    if (typeof section !== "object" || section === null || Array.isArray(section)) throw invalid("sections");
    const record = section as Record<string, unknown>;
    const parsedCategory = category(record.category, "sections.category");
    if (!parsedCategory || !Array.isArray(record.items) || record.items.some((item) => typeof item !== "string")) {
      throw invalid("sections");
    }
    return { category: parsedCategory, items: record.items as string[] };
  });
}

function nullableText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalid(field);
  return value;
}

function requiredText(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && !value.trim())) throw invalid(field);
  return value;
}

function nullableIso(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) throw invalid(field);
  return date.toISOString();
}

function invalid(field: string): ApiError {
  return new ApiError("bad_gateway", `The changelog service returned an invalid ${field}.`);
}
