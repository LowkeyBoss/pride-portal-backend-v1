export const RANKS = ["junior_mod", "moderator", "senior_mod", "admin", "owner"] as const;
export type Rank = (typeof RANKS)[number];
export const RANK_ORDER: Record<Rank, number> = {
  junior_mod: 1,
  moderator: 2,
  senior_mod: 3,
  admin: 4,
  owner: 5,
};

export function isRank(v: string): v is Rank {
  return (RANKS as readonly string[]).includes(v);
}

/** Full permission catalog (107 keys). Unknown keys always fail closed. */
export const PERMISSION_CATALOG = [
  // staff
  "view:staff",
  "view:staff_private",
  "view:staff_contact",
  "manage:staff",
  "create:staff",
  "manage:staff_status",
  "manage:staff_standing",
  "manage:staff_rank",
  "manage:staff_termination",
  "view:staff_history",
  "manage:staff_history",
  "view:staff_activity",
  "view:staff_activity_all",
  // records
  "view:records",
  "view:records_private",
  "create:records",
  "manage:records",
  "delete:records",
  // evaluations
  "view:evaluations",
  "view:evaluations_all",
  "create:evaluations",
  "manage:evaluations",
  "view:evaluation_schedules",
  "manage:evaluation_schedules",
  // training
  "view:training",
  "view:training_all",
  "manage:training",
  "manage:training_catalog",
  "assign:training",
  "complete:training",
  // documents
  "view:documents",
  "view:documents_drafts",
  "create:documents",
  "manage:documents",
  "publish:documents",
  "delete:documents",
  "manage:document_collaborators",
  "manage:document_order",
  "view:document_revisions",
  "restore:document_revisions",
  // moderation content
  "view:moderation_procedures",
  "manage:moderation_procedures",
  "view:punishment_guidelines",
  "manage:punishment_guidelines",
  // teams
  "view:teams",
  "manage:teams",
  "manage:team_members",
  "view:team_bulletins",
  "manage:team_bulletins",
  "view:commendations",
  "create:commendations",
  "manage:commendations",
  // announcements
  "view:announcements",
  "create:announcements",
  "manage:announcements",
  "delete:announcements",
  // requests
  "view:requests",
  "view:requests_all",
  "create:requests",
  "manage:requests",
  // suggestions
  "view:suggestions",
  "create:suggestions",
  "vote:suggestions",
  "manage:suggestions",
  // calendar
  "view:calendar",
  "create:calendar",
  "manage:calendar",
  "delete:calendar",
  // notifications
  "view:notifications",
  "manage:notifications",
  // changelog
  "view:changelog",
  "create:changelog",
  "manage:changelog",
  "delete:changelog",
  // applications
  "view:applications",
  "manage:applications",
  "view:application_submissions",
  "manage:application_submissions",
  "manage:application_privacy",
  // dashboard / search / analytics
  "view:dashboard",
  "view:search",
  "view:analytics",
  "view:analytics_sensitive",
  // settings / profile
  "view:settings",
  "manage:own_profile",
  "manage:profile_links",
  "manage:appearance",
  "manage:other_profiles",
  // media
  "view:backgrounds",
  "upload:media",
  "manage:backgrounds",
  "delete:backgrounds",
  // security / admin
  "view:audit",
  "view:audit_sensitive",
  "view:sessions",
  "manage:sessions",
  "view:admin_sessions",
  "manage:admin_sessions",
  "view:login_history",
  "view:ip_details",
  "view:health",
  "view:permissions",
  "manage:permissions",
  "manage:admins",
  "manage:portal",
  // impersonation
  "view:impersonation",
  "use:impersonation",
  "view:master_impersonation",
  "use:master_impersonation",
  // misc
  "view:profile_links",
  "view:staff_directory",
  "export:data",
] as const;

export type Permission = (typeof PERMISSION_CATALOG)[number];
const CATALOG_SET = new Set<string>(PERMISSION_CATALOG);
export function isKnownPermission(p: string): p is Permission {
  return CATALOG_SET.has(p);
}

export const OWNER_ONLY: readonly string[] = [
  "manage:permissions",
  "manage:admins",
  "manage:portal",
  "manage:teams",
];

const JUNIOR: string[] = [
  "view:staff",
  "view:staff_directory",
  "view:staff_activity",
  "view:evaluations",
  "view:training",
  "complete:training",
  "view:documents",
  "view:moderation_procedures",
  "view:punishment_guidelines",
  "view:teams",
  "view:team_bulletins",
  "view:commendations",
  "view:announcements",
  "view:requests",
  "create:requests",
  "view:suggestions",
  "create:suggestions",
  "vote:suggestions",
  "view:calendar",
  "view:notifications",
  "manage:notifications",
  "view:changelog",
  "view:dashboard",
  "view:search",
  "view:settings",
  "manage:own_profile",
  "manage:profile_links",
  "view:profile_links",
  "manage:appearance",
  "view:backgrounds",
  "upload:media",
  "view:sessions",
  "manage:sessions",
  "view:records",
];

const MODERATOR: string[] = [
  ...JUNIOR,
  "create:commendations",
  "create:calendar",
  "view:staff_contact",
  "view:analytics",
];

const SENIOR: string[] = [
  ...MODERATOR,
  "create:records",
  "view:records_private",
  "view:staff_history",
  "view:evaluations_all",
  "view:training_all",
  "assign:training",
  "create:documents",
  "view:documents_drafts",
  "view:document_revisions",
  "create:announcements",
  "view:requests_all",
  "manage:requests",
  "manage:calendar",
  "view:evaluation_schedules",
  "create:evaluations",
  "view:staff_activity_all",
  "view:impersonation",
];

const ADMIN: string[] = [
  ...SENIOR,
  "view:staff_private",
  "manage:staff",
  "create:staff",
  "manage:staff_status",
  "manage:staff_standing",
  "manage:staff_rank",
  "manage:staff_history",
  "manage:records",
  "manage:evaluations",
  "manage:evaluation_schedules",
  "manage:training",
  "manage:training_catalog",
  "manage:documents",
  "publish:documents",
  "manage:document_collaborators",
  "manage:document_order",
  "restore:document_revisions",
  "manage:moderation_procedures",
  "manage:punishment_guidelines",
  "manage:team_members",
  "manage:team_bulletins",
  "manage:commendations",
  "manage:announcements",
  "delete:announcements",
  "manage:suggestions",
  "delete:calendar",
  "create:changelog",
  "manage:changelog",
  "view:applications",
  "manage:applications",
  "view:application_submissions",
  "manage:application_submissions",
  "manage:application_privacy",
  "view:analytics_sensitive",
  "manage:other_profiles",
  "manage:backgrounds",
  "delete:backgrounds",
  "view:audit",
  "view:admin_sessions",
  "manage:admin_sessions",
  "view:login_history",
  "view:ip_details",
  "view:health",
  "view:permissions",
  "use:impersonation",
  "export:data",
];

export const BASELINE_PERMISSIONS: Record<Rank, string[]> = {
  junior_mod: unique(JUNIOR),
  moderator: unique(MODERATOR),
  senior_mod: unique(SENIOR),
  admin: unique(ADMIN),
  owner: [...PERMISSION_CATALOG],
};

function unique(v: string[]) {
  return [...new Set(v)];
}

export type Override = { scope: "rank" | "user"; permission: string; effect: "allow" | "deny" };

/** Deny wins. Owner short-circuits. Owner-only never delegated. */
export function computeEffectivePermissions(
  rank: Rank,
  overrides: Override[],
): Set<string> {
  if (rank === "owner") return new Set(PERMISSION_CATALOG);
  const effective = new Set(BASELINE_PERMISSIONS[rank]);
  const denies = new Set<string>();
  for (const o of overrides) {
    if (!isKnownPermission(o.permission)) continue;
    if (o.effect === "deny") denies.add(o.permission);
    else if (!OWNER_ONLY.includes(o.permission)) effective.add(o.permission);
  }
  for (const p of OWNER_ONLY) effective.delete(p);
  for (const d of denies) effective.delete(d);
  return effective;
}

export const READ_ONLY_IMPERSONATION_STRIPPED = [
  "view:ip_details",
  "view:login_history",
  "view:master_impersonation",
];

/** Highest rank an actor may assign to someone else (strictly below own rank, except owner). */
export function assignableRanks(actorRank: Rank): Rank[] {
  if (actorRank === "owner") return RANKS.filter((r) => r !== "owner");
  return RANKS.filter((r) => RANK_ORDER[r] < RANK_ORDER[actorRank]);
}

export function canActOn(actorRank: Rank, targetRank: Rank): boolean {
  if (actorRank === "owner") return targetRank !== "owner";
  return RANK_ORDER[actorRank] > RANK_ORDER[targetRank];
}
