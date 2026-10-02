/**
 * Evaluation DTO — the exact `Evaluation` entity the frontend contract
 * requires (frontendcontract §10.4, §5 `GET|POST /evaluations`):
 *
 *   { id, staffId, evaluatorId, evaluationDate, period,
 *     status(completed|scheduled|in_progress),
 *     scores{moderation,communication,teamwork,activity,judgment},
 *     overallScore, standing(null|…), strengths[], improvements[], notes,
 *     nextEvaluationDate, acknowledged, createdAt, updatedAt }
 *
 * Deliberately narrow: no internal fields (dueAt, archivedAt, template
 * references) cross the API boundary.
 */
import type { Evaluation, EvaluationScoreFields, EvaluationStatus } from "@/db/collections";
import { ApiError } from "@/lib/errors";

export type EvaluationDto = {
  id: string;
  staffId: string;
  evaluatorId: string | null;
  evaluationDate: string | null;
  period: string;
  status: EvaluationStatus;
  scores: EvaluationScoreFields;
  overallScore: number | null;
  standing: string | null;
  strengths: string[];
  improvements: string[];
  notes: string;
  nextEvaluationDate: string | null;
  acknowledged: boolean;
  createdAt: string;
  updatedAt: string;
};

export function evaluationDto(row: Evaluation): EvaluationDto {
  return {
    id: row.id,
    staffId: row.staffId,
    evaluatorId: row.evaluatorId ?? null,
    evaluationDate: isoOrNull(row.evaluationDate),
    period: row.period,
    status: row.status,
    scores: scoresDto(row.scores),
    overallScore: finiteOrNull(row.overallScore),
    standing: row.standing ?? null,
    strengths: strings(row.strengths),
    improvements: strings(row.improvements),
    notes: row.notes ?? "",
    nextEvaluationDate: isoOrNull(row.nextEvaluationDate),
    acknowledged: Boolean(row.acknowledged),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export const EVALUATION_CRITERIA = [
  "moderation",
  "communication",
  "teamwork",
  "activity",
  "judgment",
] as const;

/**
 * Validate a `complete` request's scores. All five criteria must be present as
 * finite numbers in the 0..100 range; unknown keys are rejected so stored
 * documents never gain undeclared fields.
 */
export function parseScores(value: unknown): EvaluationScoreFields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError("bad_request", "`scores` must be an object.");
  }
  const raw = value as Record<string, unknown>;
  const out = {} as EvaluationScoreFields;
  for (const key of EVALUATION_CRITERIA) {
    const v = raw[key];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new ApiError("bad_request", `\`scores.${key}\` must be a number.`);
    }
    if (v < 0 || v > 100) {
      throw new ApiError("bad_request", `\`scores.${key}\` must be between 0 and 100.`);
    }
    out[key] = v;
  }
  for (const key of Object.keys(raw)) {
    if (!(EVALUATION_CRITERIA as readonly string[]).includes(key)) {
      throw new ApiError("bad_request", `\`scores.${key}\` is not a recognized criterion.`);
    }
  }
  return out;
}

/** Arithmetic mean of the five criteria, rounded to one decimal. */
export function overallScoreOf(scores: EvaluationScoreFields): number {
  const values = EVALUATION_CRITERIA.map((key) => scores[key] ?? 0);
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  return Math.round(mean * 10) / 10;
}

function scoresDto(value: unknown): EvaluationScoreFields {
  const raw = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const out = {} as EvaluationScoreFields;
  for (const key of EVALUATION_CRITERIA) {
    out[key] = finiteOrNull(raw[key]);
  }
  return out;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function iso(value: Date | string | null | undefined): string {
  const date = new Date(value as Date);
  if (Number.isNaN(date.getTime())) throw new ApiError("internal_error", "Invalid stored date.");
  return date.toISOString();
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = new Date(value as Date);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
