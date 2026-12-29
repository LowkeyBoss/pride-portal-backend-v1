import { wireQuestion } from "./application-wire";
import { ApiError, safeJsonObject } from "@/lib/http";

export const APPLICATION_QUESTION_TYPES = [
  "short_text",
  "long_text",
  "single_choice",
  "select",
  "multiple_choice",
  "yes_no",
  "date",
  "number",
] as const;
export type ApplicationQuestionType = (typeof APPLICATION_QUESTION_TYPES)[number];

export type ApplicationFormSettingsDto = {
  introMessage: string;
  confirmationMessage: string;
  allowMultipleSubmissions: boolean;
};

export type ApplicationFormDto = {
  id: string;
  historyKey: string;
  versionLabel: string;
  title: string;
  description: string;
  questions: Record<string, unknown>[];
  settings: ApplicationFormSettingsDto;
  updatedAt: string;
};

export type ApplicationManagerSettingsDto = {
  open: boolean;
  closedMessage: string;
  opensAt: string | null;
  activeFormId: string | null;
  updatedBy: string | null;
  updatedAt: string;
};

export function applicationFormDto(row: Record<string, unknown>): ApplicationFormDto {
  return {
    id: requiredText(row.id, "id"),
    historyKey: requiredText(row.historyKey, "historyKey"),
    versionLabel: requiredText(row.versionLabel, "versionLabel", true),
    title: requiredText(row.title, "title"),
    description: requiredText(row.description, "description", true),
    questions: parseQuestions(row.questions, "bad_gateway"),
    settings: parseSettings(row.formSettings, "bad_gateway"),
    updatedAt: iso(row.updatedAt, "updatedAt"),
  };
}

export function applicationManagerSettingsDto(row: Record<string, unknown>): ApplicationManagerSettingsDto {
  if (typeof row.open !== "boolean") throw invalid("open");
  if (typeof row.closedMessage !== "string") throw invalid("closedMessage");
  if (row.activeFormId !== null && typeof row.activeFormId !== "string") throw invalid("activeFormId");
  if (row.updatedBy !== null && typeof row.updatedBy !== "string") throw invalid("updatedBy");
  return {
    open: row.open,
    closedMessage: row.closedMessage,
    opensAt: row.opensAt === null ? null : iso(row.opensAt, "opensAt"),
    activeFormId: row.activeFormId,
    updatedBy: row.updatedBy,
    updatedAt: iso(row.updatedAt, "updatedAt"),
  };
}

export function parseQuestions(value: unknown, errorCode: "bad_request" | "bad_gateway" = "bad_request"): Record<string, unknown>[] {
  const fail = (field: string): never => {
    throw errorCode === "bad_gateway"
      ? invalid(field)
      : new ApiError("bad_request", `\`${field}\` is invalid.`);
  };
  if (!Array.isArray(value) || value.length > 100) return fail("questions");
  return value.map((question) => {
    let parsed: Record<string, unknown>;
    try {
      parsed = safeJsonObject(question, "question", { maxBytes: 20_000, maxDepth: 6, maxKeys: 100 });
    } catch {
      return fail("questions");
    }
    if (typeof parsed.type !== "string" || !(APPLICATION_QUESTION_TYPES as readonly string[]).includes(parsed.type)) {
      return fail("questions.type");
    }
    if (typeof parsed.id !== "string" || !parsed.id.trim()) return fail("questions.id");
    if (typeof parsed.prompt !== "string") return fail("questions.prompt");
    return wireQuestion(parsed);
  });
}

export function parseSettings(value: unknown, errorCode: "bad_request" | "bad_gateway" = "bad_request"): ApplicationFormSettingsDto {
  const fail = (field: string): never => {
    throw errorCode === "bad_gateway"
      ? invalid(field)
      : new ApiError("bad_request", `\`settings.${field}\` is invalid.`);
  };
  let settings: Record<string, unknown>;
  try {
    settings = safeJsonObject(value, "settings", { maxBytes: 10_000, maxDepth: 4, maxKeys: 100 });
  } catch {
    return fail("settings");
  }
  const allowed = new Set(["introMessage", "confirmationMessage", "allowMultipleSubmissions"]);
  if (Object.keys(settings).some((key) => !allowed.has(key))) return fail("settings");
  if (typeof settings.introMessage !== "string") return fail("introMessage");
  if (typeof settings.confirmationMessage !== "string") return fail("confirmationMessage");
  if (typeof settings.allowMultipleSubmissions !== "boolean") return fail("allowMultipleSubmissions");
  return {
    introMessage: settings.introMessage,
    confirmationMessage: settings.confirmationMessage,
    allowMultipleSubmissions: settings.allowMultipleSubmissions,
  };
}

function requiredText(value: unknown, field: string, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && !value.trim())) throw invalid(field);
  return value;
}

function iso(value: unknown, field: string): string {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) throw invalid(field);
  return date.toISOString();
}

function invalid(field: string): ApiError {
  return new ApiError("bad_gateway", `The applications service returned an invalid ${field}.`);
}
