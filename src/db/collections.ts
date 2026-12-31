/**
 * MongoDB collection typings for the Pride Haven Staff Portal backend.
 *
 * Conventions:
 * - `_id` is a human-readable string id (`staff_<hex>`, `sess_<hex>`, ...).
 *   This preserves the API contract: every resource keeps a stable string `id`.
 * - Field names are camelCase and intentionally mirror the previous data model
 *   so business logic and API responses are unchanged.
 * - Join/edge documents use a composite `_id` (`<a>::<b>`) which enforces the
 *   same uniqueness the relational composite keys provided.
 */

/**
 * Runtime catalog of application collections. Keeping the names in one array
 * lets the read-only initialization planner compare the real catalog with the
 * same source used by the typed data-access layer.
 *
 * Internal bootstrap bookkeeping collections are deliberately NOT listed here:
 * they are created only by the explicitly enabled bootstrap workflow and must
 * never become an implicit runtime schema requirement.
 */
export const COLLECTION_NAMES = [
  "staffAccounts",
  "staffSessions",
  "loginEvents",
  "rateLimitHits",
  "permissionOverrides",
  "permissionRevisions",
  "auditLogs",
  "staffActivity",
  "staffRecords",
  "staffHistory",
  "evaluationTemplates",
  "evaluations",
  "evaluationSchedules",
  "trainingTracks",
  "trainingModules",
  "trainingProgress",
  "trainingAssignments",
  "documents",
  "documentRevisions",
  "documentCollaborators",
  "documentBookmarks",
  "teams",
  "teamMembers",
  "teamBulletins",
  "commendations",
  "announcements",
  "announcementReads",
  "requests",
  "suggestions",
  "suggestionVotes",
  "calendarEvents",
  "notifications",
  "changelogs",
  "applications",
  "applicationSubmissions",
  "applicationManagerSettings",
  "profileLinks",
  "backgrounds",
] as const;

export type CollectionName = (typeof COLLECTION_NAMES)[number];

/** The application catalog used by initialization planning and reconciliation. */
export const APPLICATION_COLLECTION_NAMES: readonly CollectionName[] = COLLECTION_NAMES;

/** Stored shape (has `_id`). */
// Domain types after ISO hydration; the persistence boundary supplies both stamps.
export type Doc<T> = T & { _id: string; createdAt?: Date; updatedAt?: Date };
/** API shape returned to clients (has `id`, never `_id`). */
export type Api<T> = T & { id: string };

export interface StaffStatistics {
  reportsHandled: number;
  ticketsHandled: number;
  ticketsSubmitted: number;
  moderations: number;
  messages30d: number;
  voiceHours30d: number;
  activityScore: number;
  activityTrend: number[];
  actionMix: { warnings: number; mutes: number; kicks: number; bans: number };
  avgResponseMinutes: number;
  hourly: number[];
}

export interface StaffAccountFields {
  staffCode: string;
  username: string;
  email: string | null;
  displayName: string;
  passwordHash: string;
  rank: string;
  status: string; // active | suspended | terminated | disabled (login/account state)
  staffStatus?: string; // active | away | on_leave | inactive (portal profile state)
  standing: string;
  standingReason: string | null;
  standingScore?: number | null;
  standingHistory?: { date: Date | string; score: number }[];
  standingNotes?: string | null;
  staffStatusSince?: Date | null;
  staffStatusReason?: string | null;
  statusReason?: string | null;
  statusSince: Date;
  staffSince?: string | null;
  birthYear?: number | null;
  birthdayVisible?: boolean;
  mentorId?: string | null;
  statistics?: StaffStatistics;
  mustChangePassword: boolean;
  tokenVersion: number;
  discordId: string | null;
  discordUsername: string | null;
  avatarUrl: string | null;
  bannerUrl: string | null;
  birthday: string | null; // MM-DD-YYYY
  timezone: string | null;
  pronouns: string | null;
  bio: string | null;
  joinedAt: string; // canonical join day (not a timestamp)
  lastLoginAt?: Date;
  passwordChangedAt?: Date;
  terminatedAt?: Date;
  lastActiveAt: Date | null;
  settings: Record<string, unknown>;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type StaffAccountDoc = Doc<StaffAccountFields>;
export type StaffAccount = Api<StaffAccountFields>;

export interface StaffSessionFields {
  staffId: string;
  tokenVersion: number;
  userAgent: string | null;
  ip: string | null;
  label: string | null;
  trusted: boolean;
  createdAt: Date;
  lastSeenAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  impersonatingId: string | null;
  impersonationMode: string | null; // read_only | master
  impersonationStartedAt: Date | null;
  /**
   * `false` when the user signed in WITHOUT "remember me": the browser cookies
   * are session cookies (no Max-Age) and are discarded when the browser closes.
   * Absent on sessions created before this flag existed — treated as `true`.
   */
  persistent?: boolean;
}
export type StaffSessionDoc = Doc<StaffSessionFields>;
export type StaffSession = Api<StaffSessionFields>;

export interface LoginEventFields {
  staffId: string | null;
  identifier: string;
  success: boolean;
  reason: string | null;
  ip: string | null;
  userAgent: string | null;
  method: string;
  sessionId?: string | null;
  createdAt: Date;
}
export type LoginEventDoc = Doc<LoginEventFields>;
export type LoginEvent = Api<LoginEventFields>;

/**
 * Fixed-window rate-limit counter. `_id` is `<bucket>::<windowStartMs>`, so a
 * single atomic $inc claims a request's rank within the window. Legacy
 * hit-log documents (one per request, pre-burst-fix) share the collection and
 * expire away via the existing TTL index.
 */
export interface RateLimitBucketFields {
  bucket: string;
  windowStart: string;
  count: number;
  expiresAt: string;
  purgeAt: Date;
}
export type RateLimitBucketDoc = Doc<RateLimitBucketFields>;

export interface PermissionOverrideFields {
  permissionGrantedAt?: Date;
  permissionRevokedAt?: Date;
  scope: string; // rank | user
  subject: string; // rank name or staff id
  permission: string;
  effect: string; // allow | deny
  note?: string | null;
  createdAt: Date;
  createdBy: string | null;
  updatedAt?: Date;
  updatedBy?: string | null;
}
export type PermissionOverrideDoc = Doc<PermissionOverrideFields>;
export type PermissionOverride = Api<PermissionOverrideFields>;

export interface PermissionRevisionFields {
  revision: string;
  updatedAt: Date;
  updatedBy: string | null;
}
export type PermissionRevisionDoc = Doc<PermissionRevisionFields>;

export interface AuditLogFields {
  actorId: string | null;
  impersonatedId: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  severity: string;
  metadata: Record<string, unknown>;
  ip: string | null;
  createdAt: Date;
}
export type AuditLogDoc = Doc<AuditLogFields>;
export type AuditLog = Api<AuditLogFields>;

export interface StaffActivityFields {
  staffId: string;
  kind: string;
  message: string;
  href: string | null;
  visibility: string; // staff | private
  actorId: string | null;
  createdAt: Date;
}
export type StaffActivityDoc = Doc<StaffActivityFields>;
export type StaffActivity = Api<StaffActivityFields>;

export interface StaffRecordFields {
  staffId: string;
  type: string;
  kind?: string;
  visibility: string; // private | staff
  severity: string;
  title: string;
  body: string;
  description?: string;
  status?: string; // open | resolved | archived
  resolution?: string | null;
  resolutionNote?: string | null;
  resolvedBy?: string | null;
  resolvedAt?: Date | null;
  acknowledgedAt?: Date | null;
  reviewAt?: string | null;
  occurredAt?: Date;
  followUpAt?: string | null;
  internalNotes?: string;
  sourceWarningId?: string | null;
  recordId?: string | null;
  linkedRecordId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type StaffRecordDoc = Doc<StaffRecordFields>;
export type StaffRecord = Api<StaffRecordFields>;

export interface StaffHistoryFields {
  staffId: string;
  kind: string;
  type?: string;
  fromValue: string | null;
  toValue: string | null;
  reason: string | null;
  title?: string | null;
  description?: string | null;
  icon?: string | null;
  timeKnown?: boolean;
  reference?: string | null;
  metadata?: Record<string, unknown> | null;
  occurredAt: Date | null;
  eventDate?: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt?: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type StaffHistoryDoc = Doc<StaffHistoryFields>;
export type StaffHistory = Api<StaffHistoryFields>;

export interface EvaluationTemplateFields {
  name: string;
  description: string;
  criteria: { key: string; label: string; weight: number }[];
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
export type EvaluationTemplateDoc = Doc<EvaluationTemplateFields>;
export type EvaluationTemplate = Api<EvaluationTemplateFields>;

export interface EvaluationScoreFields {
  moderation: number | null;
  communication: number | null;
  teamwork: number | null;
  activity: number | null;
  judgment: number | null;
}

/** `scheduled` (assigned) | `in_progress` | `completed`. */
export const EVALUATION_STATUSES = ["scheduled", "in_progress", "completed"] as const;
export type EvaluationStatus = (typeof EVALUATION_STATUSES)[number];

export interface EvaluationFields {
  staffId: string;
  evaluatorId: string | null;
  period: string;
  status: EvaluationStatus;
  /** When the scheduled evaluation is due (from the `assign` action). */
  dueAt: string | null;
  /** When the evaluation was completed. */
  evaluationDate: string | null;
  completedAt?: Date;
  scores: EvaluationScoreFields;
  overallScore: number | null;
  /** Subject's standing at completion — a snapshot only. Never written by completions. */
  standing: string | null;
  strengths: string[];
  improvements: string[];
  /** Free-text notes; the frontend sends this field as `feedback` on `complete`. */
  notes: string;
  nextEvaluationDate: string | null;
  acknowledged: boolean;
  acknowledgedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type EvaluationDoc = Doc<EvaluationFields>;
export type Evaluation = Api<EvaluationFields>;

export interface EvaluationScheduleFields {
  staffId: string;
  cadenceDays: number;
  nextDueAt: string;
  lastCompletedAt: Date | null;
  assigneeId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type EvaluationScheduleDoc = Doc<EvaluationScheduleFields>;
export type EvaluationSchedule = Api<EvaluationScheduleFields>;

/* ------------------------------- training ----------------------------- */

export const TRACK_STATUSES = ["draft", "published", "archived"] as const;
export type TrackStatus = (typeof TRACK_STATUSES)[number];

/** Who a track is required for. */
export type TrackRequirement = { kind: "everyone" } | { kind: "rank"; role: string };

export interface TrainingTrackFields {
  publishedAt?: Date;
  title: string;
  icon: string;
  accent: string;
  description: string;
  requirement: TrackRequirement;
  eligibleStaffIds: string[];
  status: TrackStatus;
  order: number;
  metadata: Record<string, unknown>;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type TrainingTrackDoc = Doc<TrainingTrackFields>;
export type TrainingTrack = Api<TrainingTrackFields>;

export const MODULE_TYPES = ["lesson", "article", "quiz", "assessment"] as const;
export type TrainingModuleType = (typeof MODULE_TYPES)[number];

export const MODULE_STATUSES = ["draft", "published", "archived"] as const;
export type ModuleStatus = (typeof MODULE_STATUSES)[number];

export const COMPLETION_RULES = ["read", "quiz", "manual"] as const;
export type CompletionRule = (typeof COMPLETION_RULES)[number];

export interface TrainingModuleSection {
  id: string;
  heading: string;
  body: string;
}

export interface TrainingModuleQuizItem {
  id: string;
  prompt: string;
  options: string[];
  answerIndex: number;
  explanation: string;
}

export interface TrainingModuleFields {
  publishedAt?: Date;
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
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type TrainingModuleDoc = Doc<TrainingModuleFields>;
export type TrainingModule = Api<TrainingModuleFields>;

/**
 * Per-member, per-module progress. Rows exist only when they were created by a
 * real event (an assignment, a start, or a completion) — no rows are invented
 * for modules a member has never touched.
 */
export const PROGRESS_STATUSES = ["not_started", "in_progress", "completed"] as const;
export type ProgressStatus = (typeof PROGRESS_STATUSES)[number];

export interface TrainingProgressFields {
  staffId: string;
  moduleId: string;
  status: ProgressStatus;
  score: number | null;
  startedAt: Date | null;
  completedAt: Date | null;
  assignedBy: string | null;
  dueDate: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export type TrainingProgressDoc = Doc<TrainingProgressFields>;
export type TrainingProgress = Api<TrainingProgressFields>;

export interface TrainingAssignmentEventFields {
  id: string;
  action: string;
  at: Date;
  by: string | null;
  note: string | null;
}

/** `assigned` | `in_progress` | `completed` | `unassigned` (kept for history). */
export const ASSIGNMENT_STATUSES = ["assigned", "in_progress", "completed", "unassigned"] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

export interface TrainingAssignmentFields {
  staffId: string;
  trackId: string;
  moduleIds: string[];
  assignedBy: string | null;
  assignedAt: Date;
  dueDate: string | null;
  note: string | null;
  status: AssignmentStatus;
  completedAt: Date | null;
  unassignedBy: string | null;
  unassignedAt: Date | null;
  unassignReason: string | null;
  events: TrainingAssignmentEventFields[];
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type TrainingAssignmentDoc = Doc<TrainingAssignmentFields>;
export type TrainingAssignment = Api<TrainingAssignmentFields>;

export interface DocumentSectionFields {
  id: string;
  heading: string;
  body: string;
}

export interface DocumentFields {
  slug: string;
  aliases: string[];
  title: string;
  summary: string;
  body: string;
  category: string | null;
  type?: "handbook" | "resource";
  description?: string;
  content?: string;
  sections?: DocumentSectionFields[];
  publishedContent?: string | null;
  publishedSections?: DocumentSectionFields[] | null;
  tags?: string[];
  status: string;
  hidden?: boolean;
  version: number;
  orderIndex: number;
  position?: number;
  hasDraft?: boolean;
  authorId: string | null;
  publishedAt: Date | null;
  lastReviewedAt?: Date | null;
  collaboratorDrafts?: {
    id: string;
    staffId: string;
    payload: Record<string, unknown>;
    baseDocumentUpdatedAt: Date | string;
    createdAt: Date;
    updatedAt: Date;
    conflicted: boolean;
  }[];
  relations?: { id: string; documentId: string; relatedDocumentId: string; kind: string; note: string | null }[];
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type DocumentDoc = Doc<DocumentFields>;
export type PortalDocument = Api<DocumentFields>;

export interface DocumentRevisionFields {
  documentId: string;
  version: number;
  title: string;
  body: string;
  summary: string;
  note: string | null;
  description?: string;
  content?: string;
  sections?: DocumentSectionFields[];
  changeSummary?: string | null;
  changedBy?: string | null;
  changedByName?: string | null;
  kind?: "published" | "restored";
  restoredFromVersion?: number | null;
  createdAt: Date;
  createdBy: string | null;
}
export type DocumentRevisionDoc = Doc<DocumentRevisionFields>;
export type DocumentRevision = Api<DocumentRevisionFields>;

export interface DocumentCollaboratorFields {
  documentId: string;
  staffId: string;
  role: string; // editor | viewer
  status?: "pending" | "accepted" | "dismissed";
  acknowledgedAt?: Date | null;
  createdAt: Date;
  createdBy: string | null;
}
export type DocumentCollaboratorDoc = Doc<DocumentCollaboratorFields>;
export type DocumentCollaborator = Api<DocumentCollaboratorFields>;

export interface DocumentBookmarkFields {
  documentId: string;
  staffId: string;
  createdAt: Date;
}
export type DocumentBookmarkDoc = Doc<DocumentBookmarkFields>;
export type DocumentBookmark = Api<DocumentBookmarkFields>;

export interface TeamFields {
  slug: string;
  name: string;
  description: string;
  color: string | null;
  leadId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type TeamDoc = Doc<TeamFields>;
export type Team = Api<TeamFields>;

export interface TeamMemberFields {
  teamId: string;
  staffId: string;
  role: string;
  createdAt: Date;
  createdBy: string | null;
}
export type TeamMemberDoc = Doc<TeamMemberFields>;
export type TeamMember = Api<TeamMemberFields>;

export interface TeamBulletinFields {
  teamId: string;
  title: string;
  body: string;
  pinned: boolean;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type TeamBulletinDoc = Doc<TeamBulletinFields>;
export type TeamBulletin = Api<TeamBulletinFields>;

export interface CommendationFields {
  staffId: string;
  teamId: string | null;
  message: string;
  archivedAt: Date | null;
  createdAt: Date;
  createdBy: string | null;
}
export type CommendationDoc = Doc<CommendationFields>;
export type Commendation = Api<CommendationFields>;

export interface AnnouncementFields {
  title: string;
  body: string;
  status: string; // draft | published | archived
  pinned: boolean;
  audience: string;
  publishedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type AnnouncementDoc = Doc<AnnouncementFields>;
export type Announcement = Api<AnnouncementFields>;

export interface AnnouncementReadFields {
  announcementId: string;
  staffId: string;
  readAt: Date;
}
export type AnnouncementReadDoc = Doc<AnnouncementReadFields>;

export interface StaffRequestFields {
  staffId: string;
  type: string;
  title: string;
  body: string;
  status: string; // open | in_review | approved | denied | cancelled
  resolutionNote: string | null;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type StaffRequestDoc = Doc<StaffRequestFields>;
export type StaffRequest = Api<StaffRequestFields>;

export interface SuggestionFields {
  staffId: string;
  title: string;
  body: string;
  status: string; // open | planned | implemented | declined
  statusNote: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type SuggestionDoc = Doc<SuggestionFields>;
export type Suggestion = Api<SuggestionFields>;

export interface SuggestionVoteFields {
  suggestionId: string;
  staffId: string;
  value: number;
  createdAt: Date;
}
export type SuggestionVoteDoc = Doc<SuggestionVoteFields>;

export interface CalendarEventFields {
  title: string;
  description: string;
  kind: string;
  startsAt: Date | string;
  endsAt: Date | string | null;
  allDay: boolean;
  location: string | null;
  teamId: string | null;
  /** Direct staff relation required by the frontend CalendarEvent DTO. */
  relatedStaffId?: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type CalendarEventDoc = Doc<CalendarEventFields>;
export type CalendarEvent = Api<CalendarEventFields>;

export interface NotificationFields {
  staffId: string;
  kind: string;
  title: string;
  body: string;
  href: string | null;
  readAt: Date | null;
  createdAt: Date;
}
export type NotificationDoc = Doc<NotificationFields>;
export type Notification = Api<NotificationFields>;

export interface ChangelogFields {
  deletedAt?: Date | null;
  publishedAt?: Date;
  version?: string | null;
  title: string;
  body?: string;
  entries?: { type: string; text: string }[];
  releasedAt?: Date | string | null;
  /** Frontend DevelopmentLogEntry fields. Legacy rows continue to use body/releasedAt. */
  category?: string | null;
  description?: string;
  recordedAt?: Date | string | null;
  precision?: "time" | "date" | null;
  build?: string | null;
  author?: string | null;
  source?: string | null;
  status?: string;
  sections?: { category: string; items: string[] }[];
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type ChangelogDoc = Doc<ChangelogFields>;
export type Changelog = Api<ChangelogFields>;

export interface ApplicationFieldDef {
  key: string;
  label: string;
  type: string;
  required?: boolean;
}

export interface ApplicationFormSettingsFields {
  introMessage: string;
  confirmationMessage: string;
  allowMultipleSubmissions: boolean;
}

export interface ApplicationManagerSettingsFields {
  open: boolean;
  closedMessage: string;
  opensAt: Date | null;
  activeFormId: string | null;
  updatedBy: string | null;
  updatedAt: Date;
}
export type ApplicationManagerSettingsDoc = Doc<ApplicationManagerSettingsFields>;
export type ApplicationManagerSettings = Api<ApplicationManagerSettingsFields>;

export interface ApplicationFields {
  publishedAt?: Date;
  slug: string;
  title: string;
  description: string;
  status: string; // legacy open | closed
  form?: ApplicationFieldDef[];
  privacy?: Record<string, unknown>;
  historyKey?: string;
  versionLabel?: string;
  questions?: Record<string, unknown>[];
  formSettings?: ApplicationFormSettingsFields;
  formStatus?: "draft" | "published" | "archived";
  archivedFromStatus?: "draft" | "published";
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type ApplicationDoc = Doc<ApplicationFields>;
export type Application = Api<ApplicationFields>;

export interface ApplicationFormSnapshotFields {
  id: string;
  historyKey: string;
  versionLabel: string;
  title: string;
  description: string;
  questions: Record<string, unknown>[];
  settings: ApplicationFormSettingsFields;
  source: string;
  sourceMetadata: Record<string, unknown>;
}

export interface ApplicationSubmissionFields {
  applicationId: string;
  staffId: string | null;
  applicantName: string;
  applicantContact: string | null;
  answers: Record<string, unknown>;
  formSnapshot: ApplicationFieldDef[] | ApplicationFormSnapshotFields;
  status: string;
  reviewNote: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  ip: string | null;
  formId?: string;
  formVersion?: string | null;
  source?: string;
  sourceMetadata?: Record<string, unknown>;
  applicantStaffId?: string | null;
  applicantEmail?: string;
  isDemo?: boolean;
  submittedAt?: Date;
  updatedBy?: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export type ApplicationSubmissionDoc = Doc<ApplicationSubmissionFields>;
export type ApplicationSubmission = Api<ApplicationSubmissionFields>;

export interface ProfileLinkFields {
  staffId: string;
  label: string;
  url: string;
  orderIndex: number;
  createdAt: Date;
  updatedAt: Date;
}
export type ProfileLinkDoc = Doc<ProfileLinkFields>;
export type ProfileLink = Api<ProfileLinkFields>;

export interface BackgroundFields {
  name: string;
  url: string;
  publicId: string | null;
  kind: string; // background | avatar | banner | media
  ownerId: string | null;
  shared: boolean;
  fit?: "cover" | "contain";
  position?: string;
  effects?: Record<string, unknown>;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  updatedBy: string | null;
}
export type BackgroundDoc = Doc<BackgroundFields>;
export type Background = Api<BackgroundFields>;
