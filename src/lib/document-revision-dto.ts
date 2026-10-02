import { ApiError } from "@/lib/http";

export type DocumentRevisionDto = {
  id: string;
  documentId: string;
  version: number;
  title: string;
  description: string;
  content: string;
  sections: { id: string; heading: string; body: string }[];
  changeSummary: string | null;
  changedBy: string | null;
  changedByName: string | null;
  kind: "published" | "restored";
  restoredFromVersion: number | null;
  createdAt: string;
};

export function documentRevisionDto(row: Record<string, unknown>): DocumentRevisionDto {
  return {
    id: text(row.id, "id"),
    documentId: text(row.documentId, "documentId"),
    version: number(row.version, "version"),
    title: text(row.title, "title"),
    description: text(row.description !== undefined ? row.description : row.summary, "description"),
    content: text(row.content !== undefined ? row.content : row.body, "content"),
    sections: sections(row.sections ?? []),
    changeSummary: nullableText(row.changeSummary !== undefined ? row.changeSummary : row.note, "changeSummary"),
    changedBy: nullableText(row.changedBy !== undefined ? row.changedBy : row.createdBy, "changedBy"),
    changedByName: nullableText(row.changedByName, "changedByName"),
    kind: kind(row.kind, row.note),
    restoredFromVersion: nullableNumber(row.restoredFromVersion, row.note),
    createdAt: iso(row.createdAt, "createdAt"),
  };
}

function sections(value: unknown): { id: string; heading: string; body: string }[] {
  if (!Array.isArray(value)) throw invalid("sections");
  return value.map((section) => {
    if (typeof section !== "object" || section === null || Array.isArray(section)) throw invalid("sections");
    const item = section as Record<string, unknown>;
    return {
      id: text(item.id, "sections.id"),
      heading: text(item.heading, "sections.heading"),
      body: text(item.body, "sections.body"),
    };
  });
}

function kind(value: unknown, note: unknown): "published" | "restored" {
  if (value === "published" || value === "restored") return value;
  if (value !== undefined && value !== null) throw invalid("kind");
  return typeof note === "string" && note.startsWith("Restored from v") ? "restored" : "published";
}

function nullableNumber(value: unknown, note: unknown): number | null {
  if (value === null || value === undefined) {
    if (typeof note === "string") {
      const match = /^Restored from v(\d+)$/.exec(note);
      if (match) return Number(match[1]);
    }
    return null;
  }
  return number(value, "restoredFromVersion");
}

function number(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalid(field);
  return value;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string") throw invalid(field);
  return value;
}

function nullableText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return text(value, field);
}

function iso(value: unknown, field: string): string {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) throw invalid(field);
  return date.toISOString();
}

function invalid(field: string): ApiError {
  return new ApiError("bad_gateway", `The document revisions service returned an invalid ${field}.`);
}
