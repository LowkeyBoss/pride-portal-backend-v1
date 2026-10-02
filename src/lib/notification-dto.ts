import { ApiError } from "@/lib/http";

export const NOTIFICATION_TYPES = [
  "evaluation",
  "evaluation_reminder",
  "announcement",
  "training",
  "birthday",
  "promotion",
  "request",
  "warning",
  "security",
  "document",
  "application",
  "system",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export type NotificationDto = {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  href: string | null;
  read: boolean;
  createdAt: string;
};

export function notificationDto(row: Record<string, unknown>): NotificationDto {
  const id = nonEmpty(row.id, "id");
  const userId = nonEmpty(row.staffId, "userId");
  if (typeof row.kind !== "string" || !(NOTIFICATION_TYPES as readonly string[]).includes(row.kind)) {
    throw invalid("type");
  }
  if (typeof row.title !== "string" || typeof row.body !== "string") throw invalid("title/body");
  const href = row.href;
  if (href !== null && href !== undefined) {
    if (typeof href !== "string" || !href.startsWith("/") || href.startsWith("//") || href.includes("\\")) {
      throw invalid("href");
    }
  }
  if (row.readAt !== null && row.readAt !== undefined && !(row.readAt instanceof Date)) {
    throw invalid("readAt");
  }
  const createdAt = iso(row.createdAt, "createdAt");
  if (row.readAt instanceof Date && !Number.isFinite(row.readAt.getTime())) throw invalid("readAt");
  return {
    id,
    userId,
    type: row.kind as NotificationType,
    title: row.title,
    body: row.body,
    href: href ?? null,
    read: row.readAt instanceof Date,
    createdAt,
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
  return new ApiError("bad_gateway", `The notifications service returned an invalid ${field}.`);
}
