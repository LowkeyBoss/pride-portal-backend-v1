import {
  pgTable,
  text,
  timestamp,
  integer,
  boolean,
  jsonb,
  index,
  uniqueIndex,
  primaryKey,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true });

/* ------------------------------------------------------------------ */
/* Identity                                                            */
/* ------------------------------------------------------------------ */

export const staffAccounts = pgTable(
  "staff_accounts",
  {
    id: text("id").primaryKey(),
    staffCode: text("staff_code").notNull(), // permanent PH-####
    username: text("username").notNull(),
    email: text("email"),
    displayName: text("display_name").notNull(),
    passwordHash: text("password_hash").notNull(),
    rank: text("rank").notNull().default("junior_mod"),
    status: text("status").notNull().default("active"), // active | suspended | terminated | disabled
    standing: text("standing").notNull().default("good"), // good | monitoring | probation | final
    standingReason: text("standing_reason"),
    statusSince: ts("status_since").defaultNow(),
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    tokenVersion: integer("token_version").notNull().default(1),
    discordId: text("discord_id"),
    discordUsername: text("discord_username"),
    avatarUrl: text("avatar_url"),
    bannerUrl: text("banner_url"),
    birthday: text("birthday"), // MM-DD
    timezone: text("timezone"),
    pronouns: text("pronouns"),
    bio: text("bio"),
    joinedAt: ts("joined_at").defaultNow(),
    lastActiveAt: ts("last_active_at"),
    settings: jsonb("settings").$type<Record<string, unknown>>().default({}).notNull(),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [
    uniqueIndex("staff_accounts_username_uq").on(t.username),
    uniqueIndex("staff_accounts_staff_code_uq").on(t.staffCode),
    uniqueIndex("staff_accounts_discord_uq").on(t.discordId),
    index("staff_accounts_rank_idx").on(t.rank),
    index("staff_accounts_status_idx").on(t.status),
  ],
);

export const staffSessions = pgTable(
  "staff_sessions",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    tokenVersion: integer("token_version").notNull().default(1),
    userAgent: text("user_agent"),
    ip: text("ip"),
    label: text("label"),
    trusted: boolean("trusted").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    absoluteExpiresAt: ts("absolute_expires_at").notNull(),
    revokedAt: ts("revoked_at"),
    impersonatingId: text("impersonating_id").references(() => staffAccounts.id, {
      onDelete: "set null",
    }),
    impersonationMode: text("impersonation_mode"), // read_only | master
    impersonationStartedAt: ts("impersonation_started_at"),
  },
  (t) => [
    index("staff_sessions_staff_idx").on(t.staffId),
    index("staff_sessions_active_idx").on(t.revokedAt),
  ],
);

export const loginEvents = pgTable(
  "login_events",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id").references(() => staffAccounts.id, { onDelete: "set null" }),
    identifier: text("identifier").notNull(),
    success: boolean("success").notNull(),
    reason: text("reason"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    method: text("method").notNull().default("password"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("login_events_staff_idx").on(t.staffId),
    index("login_events_created_idx").on(t.createdAt),
  ],
);

export const authRateLimitHits = pgTable(
  "auth_rate_limit_hits",
  {
    id: text("id").primaryKey(),
    bucket: text("bucket").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("auth_rate_limit_bucket_idx").on(t.bucket, t.createdAt)],
);

/* ------------------------------------------------------------------ */
/* Permissions                                                         */
/* ------------------------------------------------------------------ */

export const permissionOverrides = pgTable(
  "permission_overrides",
  {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(), // rank | user
    subject: text("subject").notNull(), // rank name or staff id
    permission: text("permission").notNull(),
    effect: text("effect").notNull(), // allow | deny
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: text("created_by"),
  },
  (t) => [uniqueIndex("permission_overrides_uq").on(t.scope, t.subject, t.permission)],
);

/* ------------------------------------------------------------------ */
/* Audit + activity                                                    */
/* ------------------------------------------------------------------ */

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id").references(() => staffAccounts.id, { onDelete: "set null" }),
    impersonatedId: text("impersonated_id").references(() => staffAccounts.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    severity: text("severity").notNull().default("info"), // info | low | moderate | high | critical
    metadata: jsonb("metadata").$type<Record<string, unknown>>().default({}).notNull(),
    ip: text("ip"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("audit_logs_created_idx").on(t.createdAt),
    index("audit_logs_actor_idx").on(t.actorId),
    index("audit_logs_action_idx").on(t.action),
  ],
);

export const staffActivity = pgTable(
  "staff_activity",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    message: text("message").notNull(),
    href: text("href"),
    visibility: text("visibility").notNull().default("staff"), // staff | private
    actorId: text("actor_id").references(() => staffAccounts.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("staff_activity_created_idx").on(t.createdAt),
    index("staff_activity_staff_idx").on(t.staffId, t.createdAt),
  ],
);

/* ------------------------------------------------------------------ */
/* Records / evaluations / training                                    */
/* ------------------------------------------------------------------ */

export const staffRecords = pgTable(
  "staff_records",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // note | verbal_warning | formal_warning | final_warning | commendation
    visibility: text("visibility").notNull().default("private"), // private | staff
    severity: text("severity").notNull().default("low"),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    linkedRecordId: text("linked_record_id"),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [index("staff_records_staff_idx").on(t.staffId, t.createdAt)],
);

export const staffHistory = pgTable(
  "staff_history",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // promotion | demotion | standing | status | note
    fromValue: text("from_value"),
    toValue: text("to_value"),
    reason: text("reason"),
    occurredAt: ts("occurred_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [index("staff_history_staff_idx").on(t.staffId, t.occurredAt)],
);

export const evaluationTemplates = pgTable("evaluation_templates", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  criteria: jsonb("criteria").$type<{ key: string; label: string; weight: number }[]>()
    .notNull()
    .default([]),
  archivedAt: ts("archived_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const evaluations = pgTable(
  "evaluations",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    templateId: text("template_id").references(() => evaluationTemplates.id, {
      onDelete: "set null",
    }),
    period: text("period"),
    status: text("status").notNull().default("draft"), // draft | completed
    score: integer("score"),
    scores: jsonb("scores").$type<Record<string, number>>().default({}).notNull(),
    summary: text("summary").notNull().default(""),
    completedAt: ts("completed_at"),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [index("evaluations_staff_idx").on(t.staffId, t.createdAt)],
);

export const evaluationSchedules = pgTable(
  "evaluation_schedules",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    cadenceDays: integer("cadence_days").notNull().default(90),
    nextDueAt: ts("next_due_at").notNull(),
    lastCompletedAt: ts("last_completed_at"),
    assigneeId: text("assignee_id").references(() => staffAccounts.id, { onDelete: "set null" }),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [uniqueIndex("evaluation_schedules_staff_uq").on(t.staffId)],
);

export const trainingModules = pgTable(
  "training_modules",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    body: text("body").notNull().default(""),
    category: text("category").notNull().default("general"),
    required: boolean("required").notNull().default(false),
    minutes: integer("minutes").notNull().default(15),
    orderIndex: integer("order_index").notNull().default(0),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [uniqueIndex("training_modules_slug_uq").on(t.slug)],
);

export const trainingAssignments = pgTable(
  "training_assignments",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    moduleId: text("module_id")
      .notNull()
      .references(() => trainingModules.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("assigned"), // assigned | in_progress | completed
    dueAt: ts("due_at"),
    completedAt: ts("completed_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [uniqueIndex("training_assignment_uq").on(t.staffId, t.moduleId)],
);

/* ------------------------------------------------------------------ */
/* Documents                                                           */
/* ------------------------------------------------------------------ */

export const documents = pgTable(
  "documents",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    aliases: jsonb("aliases").$type<string[]>().notNull().default([]),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    body: text("body").notNull().default(""),
    category: text("category").notNull().default("handbook"), // handbook | resource | moderation | policy
    status: text("status").notNull().default("draft"), // draft | published
    version: integer("version").notNull().default(1),
    orderIndex: integer("order_index").notNull().default(0),
    authorId: text("author_id").references(() => staffAccounts.id, { onDelete: "set null" }),
    publishedAt: ts("published_at"),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [
    uniqueIndex("documents_slug_uq").on(t.slug),
    index("documents_category_idx").on(t.category, t.status),
  ],
);

export const documentRevisions = pgTable(
  "document_revisions",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    summary: text("summary").notNull().default(""),
    note: text("note"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: text("created_by"),
  },
  (t) => [uniqueIndex("document_revisions_uq").on(t.documentId, t.version)],
);

export const documentCollaborators = pgTable(
  "document_collaborators",
  {
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("editor"), // editor | viewer
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: text("created_by"),
  },
  (t) => [primaryKey({ columns: [t.documentId, t.staffId] })],
);

export const documentBookmarks = pgTable(
  "document_bookmarks",
  {
    documentId: text("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.documentId, t.staffId] })],
);

/* ------------------------------------------------------------------ */
/* Teams                                                               */
/* ------------------------------------------------------------------ */

export const teams = pgTable(
  "teams",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    color: text("color"),
    leadId: text("lead_id").references(() => staffAccounts.id, { onDelete: "set null" }),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [uniqueIndex("teams_slug_uq").on(t.slug)],
);

export const teamMembers = pgTable(
  "team_members",
  {
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: text("created_by"),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.staffId] })],
);

export const teamBulletins = pgTable(
  "team_bulletins",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    pinned: boolean("pinned").notNull().default(false),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [index("team_bulletins_team_idx").on(t.teamId, t.createdAt)],
);

export const commendations = pgTable(
  "commendations",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    teamId: text("team_id").references(() => teams.id, { onDelete: "set null" }),
    message: text("message").notNull(),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: text("created_by"),
  },
  (t) => [index("commendations_staff_idx").on(t.staffId, t.createdAt)],
);

/* ------------------------------------------------------------------ */
/* Announcements / requests / suggestions                              */
/* ------------------------------------------------------------------ */

export const announcements = pgTable(
  "announcements",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    status: text("status").notNull().default("published"), // draft | published | archived
    pinned: boolean("pinned").notNull().default(false),
    audience: text("audience").notNull().default("all"),
    publishedAt: ts("published_at"),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [index("announcements_status_idx").on(t.status, t.createdAt)],
);

export const announcementReads = pgTable(
  "announcement_reads",
  {
    announcementId: text("announcement_id")
      .notNull()
      .references(() => announcements.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    readAt: ts("read_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.announcementId, t.staffId] })],
);

export const requests = pgTable(
  "requests",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    type: text("type").notNull().default("general"), // leave | resource | general | access
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    status: text("status").notNull().default("open"), // open | in_review | approved | denied | cancelled
    resolutionNote: text("resolution_note"),
    resolvedBy: text("resolved_by").references(() => staffAccounts.id, { onDelete: "set null" }),
    resolvedAt: ts("resolved_at"),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [index("requests_status_idx").on(t.status, t.createdAt)],
);

export const suggestions = pgTable(
  "suggestions",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    status: text("status").notNull().default("open"), // open | planned | implemented | declined
    statusNote: text("status_note"),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [index("suggestions_status_idx").on(t.status, t.createdAt)],
);

export const suggestionVotes = pgTable(
  "suggestion_votes",
  {
    suggestionId: text("suggestion_id")
      .notNull()
      .references(() => suggestions.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    value: integer("value").notNull().default(1),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.suggestionId, t.staffId] })],
);

/* ------------------------------------------------------------------ */
/* Calendar / notifications / changelog                                */
/* ------------------------------------------------------------------ */

export const calendarEvents = pgTable(
  "calendar_events",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    kind: text("kind").notNull().default("event"),
    startsAt: ts("starts_at").notNull(),
    endsAt: ts("ends_at"),
    allDay: boolean("all_day").notNull().default(false),
    location: text("location"),
    teamId: text("team_id").references(() => teams.id, { onDelete: "set null" }),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [index("calendar_events_start_idx").on(t.startsAt)],
);

export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("info"),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    href: text("href"),
    readAt: ts("read_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("notifications_staff_idx").on(t.staffId, t.createdAt)],
);

export const changelogs = pgTable(
  "changelogs",
  {
    id: text("id").primaryKey(),
    version: text("version").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    entries: jsonb("entries").$type<{ type: string; text: string }[]>().notNull().default([]),
    releasedAt: ts("released_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [index("changelogs_released_idx").on(t.releasedAt)],
);

/* ------------------------------------------------------------------ */
/* Applications                                                        */
/* ------------------------------------------------------------------ */

export const applications = pgTable(
  "applications",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: text("status").notNull().default("closed"), // open | closed
    form: jsonb("form")
      .$type<{ key: string; label: string; type: string; required?: boolean }[]>()
      .notNull()
      .default([]),
    privacy: jsonb("privacy").$type<Record<string, unknown>>().notNull().default({}),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [uniqueIndex("applications_slug_uq").on(t.slug)],
);

export const applicationSubmissions = pgTable(
  "application_submissions",
  {
    id: text("id").primaryKey(),
    applicationId: text("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    staffId: text("staff_id").references(() => staffAccounts.id, { onDelete: "set null" }),
    applicantName: text("applicant_name").notNull(),
    applicantContact: text("applicant_contact"),
    answers: jsonb("answers").$type<Record<string, string>>().notNull().default({}),
    formSnapshot: jsonb("form_snapshot")
      .$type<{ key: string; label: string; type: string; required?: boolean }[]>()
      .notNull()
      .default([]),
    status: text("status").notNull().default("submitted"), // submitted | reviewing | accepted | denied
    reviewNote: text("review_note"),
    reviewedBy: text("reviewed_by").references(() => staffAccounts.id, { onDelete: "set null" }),
    reviewedAt: ts("reviewed_at"),
    ip: text("ip"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("application_submissions_app_idx").on(t.applicationId, t.createdAt),
    index("application_submissions_created_idx").on(t.createdAt),
  ],
);

/* ------------------------------------------------------------------ */
/* Profile links / media / portal settings                             */
/* ------------------------------------------------------------------ */

export const profileLinks = pgTable(
  "profile_links",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => staffAccounts.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    url: text("url").notNull(),
    orderIndex: integer("order_index").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("profile_links_staff_idx").on(t.staffId)],
);

export const backgrounds = pgTable(
  "backgrounds",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    url: text("url").notNull(),
    publicId: text("public_id"),
    kind: text("kind").notNull().default("background"), // background | avatar | banner | media
    ownerId: text("owner_id").references(() => staffAccounts.id, { onDelete: "set null" }),
    shared: boolean("shared").notNull().default(false),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    createdBy: text("created_by"),
    updatedBy: text("updated_by"),
  },
  (t) => [index("backgrounds_owner_idx").on(t.ownerId)],
);

export const portalMeta = pgTable("portal_meta", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
