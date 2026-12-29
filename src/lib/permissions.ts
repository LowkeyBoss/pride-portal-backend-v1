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

/** Server-enforced permission names retained by the original route layer. */
const BACKEND_PERMISSION_CATALOG = [
  // staff
  "view:staff_profile",
  "view:staff_notes",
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
  "view:ip_details",
  "view:login_history",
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

/** Permission vocabulary read by the production frontend (frontendcontract §8.4). */
export const FRONTEND_PERMISSION_KEYS = [
  "view:dashboard", "view:profile", "view:directory", "view:birthdays", "view:calendar", "view:announcements",
  "view:notifications", "view:settings", "view:teams", "view:handbook", "view:resources", "view:moderation",
  "view:standing", "view:evaluations", "view:activity", "view:suggestions", "view:requests", "view:management",
  "view:mentorship", "view:analytics", "view:audit", "view:tools", "view:training", "view:training_builder",
  "view:team_training", "view:team_evaluations", "view:team_standings", "view:sensitive_info", "view:impersonation",
  "view:master_impersonation", "view:ip_details", "view:login_history", "view:sessions", "view:staff_records",
  "view:staff_history", "view:staff_applications", "view:staff_applications_bypass", "view:application_forms",
  "view:application_submissions", "view:handbook_manager", "view:resource_manager", "view:article_manager",
  "view:calendar_manager", "create:requests", "create:suggestions", "create:resources", "create:staff_records",
  "create:staff_history", "create:training_tracks", "create:training_modules", "create:application_forms",
  "edit:staff_records", "edit:staff_history", "edit:training_tracks", "edit:training_modules", "edit:application_forms",
  "archive:staff_records", "archive:staff_history", "archive:training_tracks", "archive:training_modules",
  "delete:staff_records", "delete:staff_history", "resolve:staff_records", "publish:handbook", "publish:own_resources",
  "publish:training_tracks", "publish:training_modules", "publish:application_forms", "restore:handbook_versions",
  "restore:resource_versions", "restore:application_versions", "assign:training", "unassign:training", "export:data",
  "manage:staff", "manage:admins", "manage:standing", "manage:evaluations", "manage:warnings", "manage:mentorship",
  "manage:teams", "manage:training", "manage:announcements", "manage:requests", "manage:suggestions", "manage:handbook",
  "manage:resources", "manage:other_authors_articles", "manage:changelog", "manage:calendar_events", "manage:permissions",
  "manage:sessions", "manage:account_status", "manage:portal", "manage:staff_records", "manage:animated_backgrounds",
  "manage:application_availability", "manage:application_versions", "manage:application_submissions", "team:change_rank",
  "team:edit_profile", "team:issue_warning", "team:commend", "team:post_bulletin", "team:assign_training",
  "team:schedule_evaluation", "team:publish_evaluation",
] as const;

/** Combined server + frontend vocabulary; unknown keys always fail closed. */
export const PERMISSION_CATALOG = [...new Set<string>([
  ...BACKEND_PERMISSION_CATALOG,
  ...FRONTEND_PERMISSION_KEYS,
])] as readonly string[];

export type PermissionCatalogItem = {
  id: string;
  label: string;
  description: string;
  kind: "view" | "do";
};
export type PermissionCatalogGroup = {
  id: string;
  label: string;
  description: string;
  items: PermissionCatalogItem[];
};

export function frontendPermissionCatalog(): PermissionCatalogGroup[] {
  const labels: Record<string, string> = {
    view: "View access",
    create: "Create actions",
    edit: "Edit actions",
    archive: "Archive actions",
    delete: "Delete actions",
    resolve: "Resolution actions",
    publish: "Publishing actions",
    restore: "Restore actions",
    assign: "Assignment actions",
    unassign: "Unassignment actions",
    export: "Export actions",
    manage: "Management actions",
    team: "Team-scoped actions",
  };
  const groups = new Map<string, PermissionCatalogGroup>();
  for (const id of PERMISSION_CATALOG) {
    const [prefix, name] = id.split(":", 2);
    const label = name.split("_").map((word) => word[0]?.toUpperCase() + word.slice(1)).join(" ");
    const group = groups.get(prefix) ?? {
      id: prefix,
      label: labels[prefix] ?? prefix,
      description: `${labels[prefix] ?? prefix} available in the staff portal.`,
      items: [],
    };
    group.items.push({
      id,
      label,
      description: prefix === "view"
        ? `Allows access to ${label.toLowerCase()} content.`
        : `Allows the ${label.toLowerCase()} action.`,
      kind: prefix === "view" ? "view" : "do",
    });
    groups.set(prefix, group);
  }
  return [...groups.values()];
}

export type Permission = string;
const CATALOG_SET = new Set<string>(PERMISSION_CATALOG);
export function isKnownPermission(p: string): p is Permission {
  return CATALOG_SET.has(p);
}

export const TERMINATION = "manage:staff_termination";
export const OWNER_ONLY: readonly string[] = [
  "delete:changelog",
  "view:permissions",
  "manage:permissions",
  "manage:admins",
  "manage:portal",
  "manage:teams",
];

/** Frontend UI keys mapped to the corresponding server-side route permission. */
export const FRONTEND_PERMISSION_ALIASES: Record<string, string[]> = {
  "view:directory": ["view:staff_directory"],
  "view:handbook": ["view:documents"],
  "view:resources": ["view:documents"],
  "view:moderation": ["view:moderation_procedures"],
  "view:activity": ["view:staff_activity"],
  "view:management": ["manage:staff"],
  "view:mentorship": ["view:staff_history"],
  "view:training_builder": ["manage:training_catalog"],
  "view:team_training": ["view:training_all"],
  "view:team_evaluations": ["view:evaluations_all"],
  "view:team_standings": ["view:staff_history"],
  "view:sensitive_info": ["view:staff_private"],
  "view:staff_records": ["view:records_private"],
  "view:application_forms": ["view:applications"],
  "view:application_submissions": ["view:application_submissions"],
  "view:handbook_manager": ["manage:documents"],
  "view:resource_manager": ["manage:documents"],
  "view:article_manager": ["manage:documents"],
  "view:calendar_manager": ["manage:calendar"],
  "create:resources": ["create:documents"],
  "create:staff_records": ["create:records"],
  "create:staff_history": ["manage:staff_history"],
  "create:training_tracks": ["manage:training_catalog"],
  "create:training_modules": ["manage:training_catalog"],
  "create:application_forms": ["manage:applications"],
  "edit:staff_records": ["manage:records"],
  "edit:staff_history": ["manage:staff_history"],
  "edit:training_tracks": ["manage:training_catalog"],
  "edit:training_modules": ["manage:training_catalog"],
  "edit:application_forms": ["manage:applications"],
  "archive:staff_records": ["delete:records"],
  "archive:staff_history": ["manage:staff_history"],
  "archive:training_tracks": ["manage:training_catalog"],
  "archive:training_modules": ["manage:training_catalog"],
  "delete:staff_records": ["delete:records"],
  "delete:staff_history": ["manage:staff_history"],
  "resolve:staff_records": ["manage:records"],
  "publish:handbook": ["publish:documents"],
  "publish:own_resources": ["publish:documents"],
  "publish:training_tracks": ["manage:training_catalog"],
  "publish:training_modules": ["manage:training_catalog"],
  "publish:application_forms": ["manage:applications"],
  "restore:handbook_versions": ["restore:document_revisions"],
  "restore:resource_versions": ["restore:document_revisions"],
  "restore:application_versions": ["manage:applications"],
  "unassign:training": ["assign:training"],
  "manage:standing": ["manage:staff_standing"],
  // Issuing a warning is not permission to manage private notes or acknowledge for others.
  "manage:mentorship": ["view:staff_history"],
  "manage:handbook": ["manage:documents"],
  "manage:resources": ["manage:documents"],
  "manage:other_authors_articles": ["manage:documents"],
  "manage:training": ["manage:training"],
  "manage:calendar_events": ["manage:calendar"],
  "manage:account_status": ["manage:staff_status"],
  "manage:staff_records": ["manage:records"],
  "manage:animated_backgrounds": ["manage:backgrounds"],
  "manage:application_availability": ["manage:applications"],
  "manage:application_versions": ["manage:applications"],
  "manage:application_submissions": ["manage:application_submissions"],
  "team:change_rank": ["manage:staff_rank"],
  "team:edit_profile": ["manage:other_profiles"],
  "team:issue_warning": ["create:records"],
  "team:commend": ["create:commendations"],
  "team:post_bulletin": ["manage:team_bulletins"],
  "team:assign_training": ["assign:training"],
  "team:schedule_evaluation": ["manage:evaluation_schedules"],
  "team:publish_evaluation": ["manage:evaluations"],
};

const FRONTEND_DIRECT_BASELINE: Record<Rank, string[]> = {
  junior_mod: ["view:profile"],
  moderator: ["view:profile"],
  senior_mod: ["view:profile", "view:mentorship"],
  admin: ["view:profile", "view:staff_applications", "view:management", "view:tools"],
  owner: [...FRONTEND_PERMISSION_KEYS],
};

const JUNIOR: string[] = [
  "view:standing",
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
  "view:staff_profile",
  "view:birthdays",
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
];

const ADMIN: string[] = [
  ...SENIOR,
  "manage:warnings",
  "view:impersonation",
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
  // Network identifiers and login history require a separate Owner grant.
  "view:health",
  "view:staff_notes",
  "use:impersonation",
  "export:data",
];

function frontendExpandedPermissions(rank: Rank, base: string[]): string[] {
  const expanded = new Set([...base, ...FRONTEND_DIRECT_BASELINE[rank]]);
  // Keep the exported baseline identical to what computeEffectivePermissions
  // returns before overrides. Some frontend-only baseline keys are aliases of
  // route-enforcement keys (and vice versa), so expanding in only one direction
  // makes audits and permission snapshots disagree.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [frontendKey, backendKeys] of Object.entries(FRONTEND_PERMISSION_ALIASES)) {
      const group = [frontendKey, ...backendKeys];
      if (!group.some((key) => expanded.has(key))) continue;
      for (const key of group) {
        if (OWNER_ONLY.includes(key) || expanded.has(key)) continue;
        expanded.add(key);
        changed = true;
      }
    }
  }
  return [...expanded];
}

export const BASELINE_PERMISSIONS: Record<Rank, string[]> = {
  junior_mod: frontendExpandedPermissions("junior_mod", unique(JUNIOR)),
  moderator: frontendExpandedPermissions("moderator", unique(MODERATOR)),
  senior_mod: frontendExpandedPermissions("senior_mod", unique(SENIOR)),
  admin: frontendExpandedPermissions("admin", unique(ADMIN)),
  owner: [...PERMISSION_CATALOG],
};

function unique(v: string[]) {
  return [...new Set(v)];
}

export type Override = { scope: "rank" | "user"; permission: string; effect: "allow" | "deny" };

/** Alias groups are capabilities, not additional ways around a denial. */
export function permissionGroup(key: string): string[] {
  const group = new Set([key]);
  for (const name of group) {
    for (const [alias, keys] of Object.entries(FRONTEND_PERMISSION_ALIASES)) {
      if (alias === name || keys.includes(name)) for (const k of [alias, ...keys]) group.add(k);
    }
  }
  return [...group];
}

/** Identifiable rights below Admin require an individual decision; this policy
 * authorizes Senior exceptions, not Junior/Moderator exceptions. Self-history
 * is a separate subject-owned endpoint, not authority over other applicants. */
export function assignableApplicationRight(rank: Rank, scope: "rank"|"user", permission:string) {
  if (!["view:application_submissions","manage:application_submissions","view:staff_applications","view:staff_applications_bypass"].includes(permission)) return true;
  return rank === "owner" || rank === "admin" || (rank === "senior_mod" && scope === "user");
}

/** Validate policy writes using the same absolute boundaries as effective reads. */
export function assignmentRestriction(rank: Rank, scope: Override['scope'], permission: string, effect: Override['effect']): string | null {
  if (!isKnownPermission(permission)) return 'Unknown permission key.';
  if (rank === 'owner') return 'The Owner always has full access.';
  if (OWNER_ONLY.includes(permission)) return 'This authority is permanently Owner-only.';
  if (permission === TERMINATION && rank !== 'admin') return 'Only Admins may receive delegated termination authority, for lower ranks only.';
  if (effect === 'allow' && !assignableApplicationRight(rank, scope, permission)) return rank === 'senior_mod'
    ? 'Identifiable application access requires an individual Senior Moderator grant, not a rank grant.'
    : 'This rank cannot receive identifiable application access.';
  return null;
}

export function computeEffectivePermissions(rank: Rank, overrides: Override[]): Set<string> {
  if (rank === "owner") return new Set(PERMISSION_CATALOG);
  const effective = new Set(BASELINE_PERMISSIONS[rank]);
  // Rank configuration first, individual decisions last. Within a scope a
  // denial wins even when two spellings name the same capability.
  for (const scope of ["rank", "user"] as const) for (const effect of ["allow", "deny"] as const) {
    for (const o of overrides) {
      if (o.scope !== scope || o.effect !== effect || !isKnownPermission(o.permission) || o.permission === TERMINATION) continue;
      if (assignmentRestriction(rank, scope, o.permission, effect)) continue;
      for (const key of permissionGroup(o.permission)) {
        if (effect === "deny") effective.delete(key);
        else effective.add(key);
      }
    }
  }
  for (const key of OWNER_ONLY) effective.delete(key);
  const termination = overrides.filter(o => o.permission === TERMINATION);
  const policy = termination.find(o => o.scope === "user") ?? termination.find(o => o.scope === "rank");
  if (rank === "admin" && policy?.effect === "allow") effective.add(TERMINATION);
  else effective.delete(TERMINATION);
  return effective;
}

export const READ_ONLY_IMPERSONATION_STRIPPED = [
  "view:impersonation",
  "view:master_impersonation",
  "view:ip_details",
  "view:login_history",
  "view:staff_records",
  "view:staff_notes",
  "view:application_submissions",
  "view:staff_applications",
  "view:audit_sensitive",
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
