import {
  deleteManyDocs, findMany, upsertGet, withTransaction,
  type PermissionOverride, type PermissionOverrideDoc, type StaffAccountDoc, type AuditLogDoc,
} from "@/db";
import { ApiError, enumValue, json, newId, nullableStr, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requireOwner, requirePermission } from "@/lib/auth";
import {
  BASELINE_PERMISSIONS, computeEffectivePermissions, frontendPermissionCatalog,
  assignmentRestriction, isKnownPermission, isRank, OWNER_ONLY, RANKS, TERMINATION, permissionGroup, type Rank, type Override,
} from "@/lib/permissions";
import { writeAudit, getStaffOrThrow } from "@/lib/services";
import { advancePermissionRevision, expectedPermissionRevision, readPermissionRevision } from "@/lib/permission-revision";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function publicOverride(row: PermissionOverride) {
  return {
    id: row.id, scope: row.scope, target: row.subject, permission: row.permission, effect: row.effect,
    note: row.note ?? null, updatedBy: row.updatedBy ?? row.createdBy ?? null,
    updatedAt: row.updatedAt ?? row.createdAt,
    permissionGrantedAt: row.permissionGrantedAt ?? null,
    permissionRevokedAt: row.permissionRevokedAt ?? null,
  };
}

// Never return a client-side approximation. Resolve with the very same policy
// as getActor, bracketing the reads with the optimistic concurrency revision.
async function currentOverrides() {
  for (let attempt = 0; attempt < 4; attempt++) {
    const before = await readPermissionRevision();
    const [rows, accounts, history] = await Promise.all([
      findMany<PermissionOverrideDoc>("permissionOverrides", {}, { sort: { scope: 1, subject: 1, permission: 1 } }),
      findMany<StaffAccountDoc>("staffAccounts", { archivedAt: null }, { sort: { staffCode: 1 } }),
      findMany<AuditLogDoc>("auditLogs", { action: { $in: ["permissions.override_set", "permissions.override_removed", "permissions.reset"] } }, { sort: { createdAt: -1, _id: -1 }, limit: 100 }),
    ]);
    const revision = await readPermissionRevision();
    if (before !== revision) continue;
    const active = rows.filter(r => r.permission !== TERMINATION || r.effect === "deny" || r.permissionGrantedAt);
    function resolve(rank: Rank, id?: string) {
      const overrides = active.filter(r => r.scope === "rank" ? r.subject === rank : r.subject === id);
      return [...computeEffectivePermissions(rank, overrides as Override[])].sort();
    }
    return {
      revision, overrides: active.map(publicOverride), catalog: frontendPermissionCatalog(),
      ownerOnly: OWNER_ONLY, adminOnly: [TERMINATION], ranks: RANKS, baseline: BASELINE_PERMISSIONS,
      aliases: Object.fromEntries(BASELINE_PERMISSIONS.owner.map(key => [key, permissionGroup(key)])),
      effectiveByRank: Object.fromEntries(RANKS.map(rank => [rank, resolve(rank)])),
      members: accounts.flatMap(a => isRank(a.rank) ? [{
        id: a.id, modId: a.staffCode, displayName: a.displayName, role: a.rank, status: a.status,
        pending: a.mustChangePassword, effective: a.status === "active" && !a.mustChangePassword ? resolve(a.rank, a.id) : [],
        assigned: resolve(a.rank, a.id),
      }] : []),
      history: history.map(({ id, action, createdAt, actorId, entityId, metadata }) => ({ id, action, createdAt, actorId, entityId, metadata })),
    };
  }
  throw new ApiError("conflict", "Permission settings are changing. Refresh and try again.");
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requireOwner(actor);
  requirePermission(actor, "view:permissions");
  return json(req, await currentOverrides());
});

export const PUT = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requireOwner(actor);
  requirePermission(actor, "manage:permissions");
  const expected = expectedPermissionRevision(req);
  await readPermissionRevision();
  const body = await readJson(req);
  const scope = enumValue(body, "scope", ["rank", "user"] as const, true)!;
  if (body.subject !== undefined && body.target !== undefined && body.subject !== body.target) throw new ApiError("bad_request", "Conflicting permission target.");
  const target = str(body, "target", { max: 120 }) ?? str(body, "subject", { required: true, max: 120 })!;
  const permission = str(body, "permission", { required: true, max: 120 })!;
  const effect = enumValue(body, "effect", ["allow", "deny"] as const, true)!;
  const note = nullableStr(body, "note", 500) ?? null;
  if (!isKnownPermission(permission)) throw new ApiError("bad_request", "Unknown permission key.");
  if (OWNER_ONLY.includes(permission)) throw new ApiError("forbidden", "Owner-only permissions are fixed.");
  const subject = scope === "user" ? await getStaffOrThrow(target) : null;
  const rank = subject?.rank ?? target;
  if (!isRank(rank)) throw new ApiError("bad_request", "Unknown target rank.");
  const restriction = assignmentRestriction(rank, scope, permission, effect);
  if (restriction) throw new ApiError("forbidden", restriction);
  if (subject?.archivedAt || (effect === 'allow' && subject && (subject.status !== 'active' || subject.mustChangePassword))) {
    throw new ApiError("forbidden", "Choose an active staff member who has completed first login.");
  }
  const issuer = actor.realAccount.id;
  const allAdmins = permission === TERMINATION && scope === "rank";
  const recipients = allAdmins ? (await findMany<StaffAccountDoc>("staffAccounts", { rank: "admin", archivedAt: null, status: "active" })).map(a => a.id) : [];
  await withTransaction(async session => {
    const revision = await advancePermissionRevision(expected, issuer, session);
    const now = new Date();
    const stamp = effect === "allow" ? { permissionGrantedAt: now } : { permissionRevokedAt: now };
    // Applying an explicit all-Admins policy resets exceptions. The UI asks
    // for confirmation; subsequent individual exceptions take precedence.
    if (allAdmins) await deleteManyDocs<PermissionOverrideDoc>("permissionOverrides", { scope: "user", permission }, session);
    // Equivalent spellings are one decision. Never persist an allow shadowed by an old alias denial.
    const aliases = permissionGroup(permission).filter(key => key !== permission);
    if (aliases.length) await deleteManyDocs<PermissionOverrideDoc>("permissionOverrides", { scope, subject: target, permission: { $in: aliases } }, session);
    const key = { scope, subject: target, permission };
    await upsertGet<PermissionOverrideDoc>("permissionOverrides", key,
      { effect, note, updatedBy: issuer, updatedAt: now, ...stamp },
      { ...key, _id: newId("perm"), createdAt: now, createdBy: issuer }, session);
    await writeAudit({ req, actor, action: "permissions.override_set", severity: "critical", entityType: scope,
      entityId: target, metadata: { scope, permission, effect, note, revision, ...stamp, ...(allAdmins ? { recipients } : {}) } }, session);
  });
  return json(req, await currentOverrides());
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requireOwner(actor);
  requirePermission(actor, "manage:permissions");
  const expected = expectedPermissionRevision(req);
  await readPermissionRevision();
  const body = req.body ? await readJson(req) : {};
  const reset = body.reset === true;
  const id = str(body, "id", { max: 120 });
  if (reset && body.confirm !== "reset-permissions") throw new ApiError("bad_request", "Resetting permissions requires confirmation.");
  const url = new URL(req.url);
  const scope = url.searchParams.get("scope"), subject = url.searchParams.get("subject"), permission = url.searchParams.get("permission");
  if (!reset && !id && (!scope || !subject || !permission)) throw new ApiError("bad_request", "Provide an override id or confirm reset.");
  let rows = await findMany<PermissionOverrideDoc>("permissionOverrides", reset ? {} : id ? { _id: id } : { scope: scope!, subject: subject!, permission: permission! });
  if (!reset && !rows.length) throw new ApiError("not_found", "Permission override not found.");
  if (!reset) {
    const selected = rows[0];
    rows = await findMany<PermissionOverrideDoc>("permissionOverrides", {scope:selected.scope,subject:selected.subject,permission:{$in:permissionGroup(selected.permission)}});
  }
  await withTransaction(async session => {
    const revision = await advancePermissionRevision(expected, actor.realAccount.id, session);
    if (reset) await deleteManyDocs<PermissionOverrideDoc>("permissionOverrides", {}, session);
    else await deleteManyDocs<PermissionOverrideDoc>("permissionOverrides", { _id: { $in: rows.map(row => row.id) } }, session);
    const removed = rows.map(row => ({ scope: row.scope, target: row.subject, permission: row.permission, effect: row.effect }));
    await writeAudit({ req, actor, action: reset ? "permissions.reset" : "permissions.override_removed",
      severity: "critical", entityType: reset ? "policy" : rows[0].scope, entityId: reset ? "all" : rows[0].subject,
      metadata: { revision, removed, permissionRevokedAt: new Date() } }, session);
  });
  return json(req, await currentOverrides());
});
