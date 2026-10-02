/**
 * Training DTOs — the exact models the frontend contract requires
 * (frontendcontract §5 `/training`, `/training/catalog`, `/training/assignments`,
 * §10.8): TrainingTrack, TrainingModule, TrainingProgressRecord,
 * TrainingAssignment, MemberTrainingOverview.
 */
import type {
  CompletionRule,
  ModuleStatus,
  TrackRequirement,
  TrackStatus,
  TrainingAssignment,
  TrainingAssignmentEventFields,
  TrainingModule,
  TrainingModuleFields,
  TrainingModuleQuizItem,
  TrainingModuleSection,
  TrainingModuleType,
  TrainingProgress,
  TrainingTrack,
  TrainingTrackFields,
} from "@/db/collections";
import { ApiError } from "@/lib/errors";
import { newId } from "@/lib/http";
import { isRank } from "@/lib/permissions";

/* -------------------------------- serializers ------------------------- */

export type TrainingModuleDto = {
  id: string;
  trackId: string | null;
  order: number;
  title: string;
  description: string;
  instructions: string;
  type: TrainingModuleType;
  durationMinutes: number;
  sections: TrainingModuleSection[];
  quiz: TrainingModuleQuizItem[];
  passingScore: number | null;
  completionRule: CompletionRule;
  status: ModuleStatus;
  metadata: Record<string, unknown>;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
  archivedAt: string | null;
};

export type TrainingTrackDto = {
  id: string;
  title: string;
  icon: string;
  accent: string;
  description: string;
  requirement: TrackRequirement;
  eligibleStaffIds: string[];
  status: TrackStatus;
  order: number;
  metadata: Record<string, unknown>;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string;
  updatedBy: string | null;
  archivedAt: string | null;
  modules: TrainingModuleDto[];
};

export type TrainingProgressDto = {
  id: string;
  staffId: string;
  moduleId: string;
  status: "not_started" | "in_progress" | "completed";
  score: number | null;
  startedAt: string | null;
  completedAt: string | null;
  assignedBy: string | null;
  dueDate: string | null;
};

export type TrainingAssignmentEventDto = {
  id: string;
  action: string;
  at: string;
  by: string | null;
  note: string | null;
};

export type TrainingAssignmentDto = {
  id: string;
  staffId: string;
  trackId: string;
  moduleIds: string[];
  assignedBy: string | null;
  assignedAt: string;
  dueDate: string | null;
  note: string | null;
  status: "assigned" | "in_progress" | "completed" | "unassigned";
  completedAt: string | null;
  unassignedBy: string | null;
  unassignedAt: string | null;
  unassignReason: string | null;
  events: TrainingAssignmentEventDto[];
};

export type MemberModuleView = {
  moduleId: string;
  title: string;
  trackId: string;
  trackTitle: string;
  status: string;
  score: number | null;
  startedAt: string | null;
  completedAt: string | null;
  dueDate: string | null;
};

export type MemberTrainingOverviewDto = {
  completed: MemberModuleView[];
  required: MemberModuleView[];
  assigned: MemberModuleView[];
  locked: MemberModuleView[];
  progress: number;
};

export function moduleDto(row: TrainingModule): TrainingModuleDto {
  return {
    id: row.id,
    trackId: row.trackId ?? null,
    order: numberOr(row.order, 0),
    title: row.title,
    description: row.description ?? "",
    instructions: row.instructions ?? "",
    type: row.type,
    durationMinutes: numberOr(row.durationMinutes, 0),
    sections: sectionsOf(row.sections),
    quiz: quizOf(row.quiz),
    passingScore: numberOrNull(row.passingScore),
    completionRule: row.completionRule,
    status: row.status,
    metadata: objectOf(row.metadata),
    createdAt: iso(row.createdAt),
    createdBy: row.createdBy ?? null,
    updatedAt: iso(row.updatedAt),
    updatedBy: row.updatedBy ?? null,
    archivedAt: isoOrNull(row.archivedAt),
  };
}

export function trackDto(row: TrainingTrack, modules: TrainingModule[]): TrainingTrackDto {
  return {
    id: row.id,
    title: row.title,
    icon: row.icon ?? "",
    accent: row.accent ?? "",
    description: row.description ?? "",
    requirement: requirementOf(row.requirement),
    eligibleStaffIds: stringsOf(row.eligibleStaffIds),
    status: row.status,
    order: numberOr(row.order, 0),
    metadata: objectOf(row.metadata),
    createdAt: iso(row.createdAt),
    createdBy: row.createdBy ?? null,
    updatedAt: iso(row.updatedAt),
    updatedBy: row.updatedBy ?? null,
    archivedAt: isoOrNull(row.archivedAt),
    modules: modules.map(moduleDto),
  };
}

export function progressDto(row: TrainingProgress): TrainingProgressDto {
  return {
    id: row.id,
    staffId: row.staffId,
    moduleId: row.moduleId,
    status: row.status,
    score: numberOrNull(row.score),
    startedAt: isoOrNull(row.startedAt),
    completedAt: isoOrNull(row.completedAt),
    assignedBy: row.assignedBy ?? null,
    dueDate: isoOrNull(row.dueDate),
  };
}

export function assignmentDto(row: TrainingAssignment): TrainingAssignmentDto {
  return {
    id: row.id,
    staffId: row.staffId,
    trackId: row.trackId,
    moduleIds: stringsOf(row.moduleIds),
    assignedBy: row.assignedBy ?? null,
    assignedAt: iso(row.assignedAt),
    dueDate: isoOrNull(row.dueDate),
    note: row.note ?? null,
    status: row.status,
    completedAt: isoOrNull(row.completedAt),
    unassignedBy: row.unassignedBy ?? null,
    unassignedAt: isoOrNull(row.unassignedAt),
    unassignReason: row.unassignReason ?? null,
    events: (Array.isArray(row.events) ? row.events : []).map((event) => ({
      id: event.id,
      action: event.action,
      at: iso(event.at),
      by: event.by ?? null,
      note: event.note ?? null,
    })),
  };
}

export function assignmentEvent(action: string, by: string | null, note: string | null, at: Date): TrainingAssignmentEventFields {
  return { id: newId("tasgev"), action, at, by, note };
}

/* --------------------------------- inputs ----------------------------- */

export function parseRequirement(value: unknown): TrackRequirement {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError("bad_request", "`requirement` must be an object.");
  }
  const raw = value as Record<string, unknown>;
  if (raw.kind === "everyone") return { kind: "everyone" };
  if (raw.kind === "rank") {
    if (typeof raw.role !== "string" || !isRank(raw.role)) {
      throw new ApiError("bad_request", "`requirement.role` must be a valid rank.");
    }
    return { kind: "rank", role: raw.role };
  }
  throw new ApiError("bad_request", '`requirement.kind` must be "everyone" or "rank".');
}

export function parseStringArray(value: unknown, field: string, max: number): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ApiError("bad_request", `\`${field}\` must be an array.`);
  if (value.length > max) throw new ApiError("bad_request", `\`${field}\` has too many entries (max ${max}).`);
  return value.map((v) => {
    if (typeof v !== "string" || !v.trim()) throw new ApiError("bad_request", `\`${field}\` entries must be non-empty strings.`);
    return v.trim();
  });
}

export function parseSections(value: unknown): TrainingModuleSection[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 200) {
    throw new ApiError("bad_request", "`sections` must be an array of at most 200 sections.");
  }
  return value.map((item) => {
    if (typeof item !== "object" || item === null) {
      throw new ApiError("bad_request", "`sections` entries must be objects.");
    }
    const raw = item as Record<string, unknown>;
    const heading = raw.heading;
    const body = raw.body;
    if (typeof heading !== "string" || typeof body !== "string") {
      throw new ApiError("bad_request", "`sections` entries need string `heading` and `body`.");
    }
    const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : newId("sec");
    return { id, heading, body };
  });
}

export function parseQuiz(value: unknown): TrainingModuleQuizItem[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 100) {
    throw new ApiError("bad_request", "`quiz` must be an array of at most 100 questions.");
  }
  return value.map((item) => {
    if (typeof item !== "object" || item === null) {
      throw new ApiError("bad_request", "`quiz` entries must be objects.");
    }
    const raw = item as Record<string, unknown>;
    if (typeof raw.prompt !== "string" || !Array.isArray(raw.options)) {
      throw new ApiError("bad_request", "`quiz` entries need a string `prompt` and an `options` array.");
    }
    const options = raw.options.map((o) => {
      if (typeof o !== "string") throw new ApiError("bad_request", "`quiz.options` entries must be strings.");
      return o;
    });
    const answerIndex = raw.answerIndex;
    if (typeof answerIndex !== "number" || !Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= options.length) {
      throw new ApiError("bad_request", "`quiz.answerIndex` must index into `options`.");
    }
    const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : newId("quiz");
    return {
      id,
      prompt: raw.prompt,
      options,
      answerIndex,
      explanation: typeof raw.explanation === "string" ? raw.explanation : "",
    };
  });
}

export function parseMetadata(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError("bad_request", "`metadata` must be an object.");
  }
  const keys = Object.keys(value as Record<string, unknown>);
  if (keys.length > 50) throw new ApiError("bad_request", "`metadata` has too many keys (max 50).");
  return value as Record<string, unknown>;
}

/** The subset of modules relevant to a member: published, in published tracks. */
export function isTrackApplicable(
  track: Pick<TrainingTrackFields, "requirement" | "eligibleStaffIds" | "status">,
  staffId: string,
  rank: string,
): boolean {
  if (track.status !== "published") return false;
  if (track.eligibleStaffIds?.includes(staffId)) return true;
  if (track.requirement.kind === "everyone") return true;
  return track.requirement.kind === "rank" && track.requirement.role === rank;
}

/* --------------------------------- helpers ---------------------------- */

function requirementOf(value: unknown): TrackRequirement {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const raw = value as Record<string, unknown>;
    if (raw.kind === "everyone") return { kind: "everyone" };
    if (raw.kind === "rank" && typeof raw.role === "string") return { kind: "rank", role: raw.role };
  }
  return { kind: "everyone" };
}

function sectionsOf(value: unknown): TrainingModuleSection[] {
  return Array.isArray(value)
    ? value.flatMap((item) => {
        if (typeof item !== "object" || item === null) return [];
        const raw = item as Record<string, unknown>;
        if (typeof raw.heading !== "string" || typeof raw.body !== "string") return [];
        return [{ id: typeof raw.id === "string" ? raw.id : "", heading: raw.heading, body: raw.body }];
      })
    : [];
}

function quizOf(value: unknown): TrainingModuleQuizItem[] {
  return Array.isArray(value)
    ? value.flatMap((item) => {
        if (typeof item !== "object" || item === null) return [];
        const raw = item as Record<string, unknown>;
        if (typeof raw.prompt !== "string" || !Array.isArray(raw.options)) return [];
        return [
          {
            id: typeof raw.id === "string" ? raw.id : "",
            prompt: raw.prompt,
            options: raw.options.filter((o): o is string => typeof o === "string"),
            answerIndex: typeof raw.answerIndex === "number" ? raw.answerIndex : 0,
            explanation: typeof raw.explanation === "string" ? raw.explanation : "",
          },
        ];
      })
    : [];
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function iso(value: Date | string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ApiError("internal_error", "Invalid stored date.");
  return date.toISOString();
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export type { TrainingModuleFields, TrainingTrackFields };
