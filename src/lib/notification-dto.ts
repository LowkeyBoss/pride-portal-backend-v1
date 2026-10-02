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

/**
 * Kinds written by earlier builds of this backend. They are not part of the
 * notification enum the frontend understands, and GET /notifications rejects a
 * whole list over one invalid row (contract §5) — so a legacy row would have
 * disabled the bell for that person forever. They are folded onto the closest
 * contract type instead; the title keeps the specific wording.
 */
const LEGACY_KINDS: Record<string, NotificationType> = {
  commendation: "system",
  request_updated: "request",
  training_assigned: "training",
  training_unassigned: "training",
  rank_change: "promotion",
  standing_change: "system",
};

export function notificationKind(raw: unknown): NotificationType {
  if (typeof raw === "string" && (NOTIFICATION_TYPES as readonly string[]).includes(raw)) {
    return raw as NotificationType;
  }
  const legacy = typeof raw === "string" ? LEGACY_KINDS[raw] : undefined;
  if (legacy) return legacy;
  throw invalid("type");
}

export function notificationDto(row: Record<string, unknown>): NotificationDto {
  const id = nonEmpty(row.id, "id");
  const userId = nonEmpty(row.staffId, "userId");
  const kind = notificationKind(row.kind);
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
    type: kind,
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
