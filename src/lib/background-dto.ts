import { ApiError, safeJsonObject } from "@/lib/http";

export type SavedBackgroundDto = {
  id: string;
  name: string;
  kind: "image" | "gif" | "video";
  mediaUrl: string;
  fit: "cover" | "contain";
  position: string;
  effects: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export function savedBackgroundDto(row: Record<string, unknown>): SavedBackgroundDto {
  const kind = row.kind;
  if (kind !== "image" && kind !== "gif" && kind !== "video") throw invalid("kind");
  if (row.fit !== "cover" && row.fit !== "contain") throw invalid("fit");
  if (typeof row.name !== "string" || !row.name.trim()) throw invalid("name");
  if (typeof row.position !== "string" || !row.position.trim()) throw invalid("position");
  if (typeof row.url !== "string" || !row.url.startsWith("https://")) throw invalid("mediaUrl");
  let effects: Record<string, unknown>;
  try {
    effects = safeJsonObject(row.effects, "effects");
  } catch {
    throw invalid("effects");
  }
  return {
    id: nonEmpty(row.id, "id"),
    name: row.name,
    kind,
    mediaUrl: row.url,
    fit: row.fit,
    position: row.position,
    effects,
    createdAt: iso(row.createdAt, "createdAt"),
    updatedAt: iso(row.updatedAt, "updatedAt"),
  };
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw invalid(field);
  return value;
}

function iso(value: unknown, field: string): string {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) throw invalid(field);
  return date.toISOString();
}

function invalid(field: string): ApiError {
  return new ApiError("bad_gateway", `The backgrounds service returned an invalid ${field}.`);
}
