import { wireAnswers } from "./application-wire";
import { ApiError, safeJsonObject } from "@/lib/http";
import { parseSettings, parseQuestions, type ApplicationFormSettingsDto } from "@/lib/applications-dto";

export const APPLICATION_SUBMISSION_STATUSES = [
  "new",
  "reviewing",
  "shortlisted",
  "declined",
  "accepted",
  "withdrawn",
] as const;
export type ApplicationSubmissionStatus = (typeof APPLICATION_SUBMISSION_STATUSES)[number];

export type ApplicationSubmissionDto = {
  id: string;
  formId: string;
  formVersion: string | null;
  formSnapshot: {
    id: string;
    historyKey: string;
    versionLabel: string;
    title: string;
    description: string;
    questions: Record<string, unknown>[];
    settings: ApplicationFormSettingsDto;
    source: string;
    sourceMetadata: Record<string, unknown>;
  };
  source: string;
  sourceMetadata: Record<string, unknown>;
  applicantStaffId: string | null;
  applicantName: string;
  applicantEmail: string;
  answers: Record<string, unknown>;
  status: ApplicationSubmissionStatus;
  isDemo: boolean;
  submittedAt: string;
  reviewedAt?: string;
  updatedAt: string;
  updatedBy: string | null;
};

export function applicationSubmissionDto(row: Record<string, unknown>): ApplicationSubmissionDto {
  const snapshot = formSnapshot(row.formSnapshot);
  const status = submissionStatus(row.status);
  const source = nonEmpty(row.source ?? snapshot.source, "source");
  object(row.sourceMetadata ?? snapshot.sourceMetadata, "sourceMetadata");
  const updatedBy = row.updatedBy !== undefined ? nullableText(row.updatedBy, "updatedBy") : nullableText(row.reviewedBy, "updatedBy");
  return {
    id: nonEmpty(row.id, "id"),
    formId: nonEmpty(row.formId ?? row.applicationId, "formId"),
    formVersion: nullableText(row.formVersion ?? null, "formVersion"),
    formSnapshot: snapshot,
    source,
    sourceMetadata: {}, // transport/source diagnostics are not part of a review
    applicantStaffId: row.applicantStaffId !== undefined
      ? nullableText(row.applicantStaffId, "applicantStaffId")
      : nullableText(row.staffId, "applicantStaffId"),
    applicantName: nonEmpty(row.applicantName, "applicantName"),
    applicantEmail: nonEmpty(row.applicantEmail ?? row.applicantContact, "applicantEmail"),
    answers: wireAnswers(snapshot.questions, object(row.answers, "answers")),
    status,
    isDemo: row.isDemo === undefined ? false : boolean(row.isDemo, "isDemo"),
    ...(row.reviewedAt ? { reviewedAt: iso(row.reviewedAt, "reviewedAt") } : {}),
    submittedAt: iso(row.submittedAt ?? row.createdAt, "submittedAt"),
    updatedAt: iso(row.updatedAt, "updatedAt"),
    updatedBy,
  };
}

function formSnapshot(value: unknown): ApplicationSubmissionDto["formSnapshot"] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid("formSnapshot");
  const raw = value as Record<string, unknown>;
  const parsedQuestions = parseQuestions(raw.questions, "bad_gateway");
  let settings: ApplicationFormSettingsDto;
  try {
    settings = parseSettings(raw.settings, "bad_gateway");
  } catch {
    throw invalid("formSnapshot.settings");
  }
  if (raw.sourceMetadata === null || raw.sourceMetadata === undefined) throw invalid("formSnapshot.sourceMetadata");
  object(raw.sourceMetadata, "formSnapshot.sourceMetadata");
  if (typeof raw.source !== "string" || !raw.source.trim()) throw invalid("formSnapshot.source");
  return {
    id: nonEmpty(raw.id, "formSnapshot.id"),
    historyKey: nonEmpty(raw.historyKey, "formSnapshot.historyKey"),
    versionLabel: nonEmpty(raw.versionLabel, "formSnapshot.versionLabel"),
    title: nonEmpty(raw.title, "formSnapshot.title"),
    description: text(raw.description, "formSnapshot.description"),
    questions: parsedQuestions,
    settings,
    source: raw.source,
    sourceMetadata: {}, // transport/source diagnostics are not part of a review
  };
}

function submissionStatus(value: unknown): ApplicationSubmissionStatus {
  const legacyMap: Record<string, ApplicationSubmissionStatus> = {
    submitted: "new",
    denied: "declined",
  };
  if (typeof value === "string" && legacyMap[value]) return legacyMap[value];
  if (typeof value === "string" && (APPLICATION_SUBMISSION_STATUSES as readonly string[]).includes(value)) {
    return value as ApplicationSubmissionStatus;
  }
  throw invalid("status");
}

function object(value: unknown, field: string): Record<string, unknown> {
  try {
    return safeJsonObject(value, field, { maxBytes: 50_000, maxDepth: 6, maxKeys: 200 });
  } catch {
    throw invalid(field);
  }
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw invalid(field);
  return value;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string") throw invalid(field);
  return value;
}

function nullableText(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw invalid(field);
  return value;
}

function boolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw invalid(field);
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
