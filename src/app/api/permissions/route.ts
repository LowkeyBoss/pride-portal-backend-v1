import {
  deleteManyDocs,
  deleteOneDoc,
  findMany,
  upsertGet,
  withTransaction,
  type PermissionOverride,
  type PermissionOverrideDoc,
} from "@/db";
import { ApiError, enumValue, json, newId, nullableStr, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import {
  BASELINE_PERMISSIONS,
  frontendPermissionCatalog,
  isKnownPermission,
  isRank,
  OWNER_ONLY,
  RANKS,
} from "@/lib/permissions";
import { audit, getStaffOrThrow } from "@/lib/services";
import {
  advancePermissionRevision,
  expectedPermissionRevision,
  readPermissionRevision,
} from "@/lib/permission-revision";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function publicOverride(row: PermissionOverride) {
  return {
    id: row.id,
    scope: row.scope,
    target: row.subject,
    permission: row.permission,
    effect: row.effect,
    note: row.note ?? null,
    updatedBy: row.updatedBy ?? row.createdBy ?? null,
    updatedAt: new Date(row.updatedAt ?? row.createdAt).toISOString(),
  };
}

async function currentOverrides() {
  const sort = { scope: 1, subject: 1, permission: 1 } as const;
  for (let attempt = 0; attempt < 4; attempt++) {
    const before = await readPermissionRevision();
    const rows = await findMany<PermissionOverrideDoc>("permissionOverrides", {}, { sort });
    const after = await readPermissionRevision();
    if (before === after) return { overrides: rows.map(publicOverride), revision: after };
  }
  throw new ApiError("conflict", "Permission settings are changing. Refresh and try again.");
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:permissions");
  const snapshot = await currentOverrides();
  return json(req, {
    ...snapshot,
    catalog: frontendPermissionCatalog(),
    ownerOnly: OWNER_ONLY,
    ranks: RANKS,
    baseline: BASELINE_PERMISSIONS,
  });
});

export const PUT = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:permissions");
  const expected = expectedPermissionRevision(req);
  await readPermissionRevision();
  const body = await readJson(req);
  const scope = enumValue(body, "scope", ["rank", "user"] as const, true)!;
  const target = str(body, "target", { max: 120 }) ?? str(body, "subject", { required: true, max: 120 })!;
  const permission = str(body, "permission", { required: true, max: 120 })!;
  const effect = enumValue(body, "effect", ["allow", "deny"] as const, true)!;
  const note = nullableStr(body, "note", 500);

  if (!isKnownPermission(permission)) throw new ApiError("bad_request", "Unknown permission key.");
  if (OWNER_ONLY.includes(permission)) {
    throw new ApiError("forbidden", "Owner-only permissions cannot be delegated or overridden.");
  }
  if (scope === "rank" && (!isRank(target) || target === "owner")) {
    throw new ApiError("bad_request", "The target rank cannot receive permission overrides.");
  }
  if (scope === "user") {
    const targetAccount = await getStaffOrThrow(target);
    if (targetAccount.rank === "owner") {
      throw new ApiError("forbidden", "Owner accounts cannot receive permission overrides.");
    }
  }

  let revision = "";
  await withTransaction(async (session) => {
    revision = await advancePermissionRevision(expected, actor.realAccount.id, session);
    await upsertGet<PermissionOverrideDoc>(
      "permissionOverrides",
      { scope, subject: target, permission },
      {
        effect,
        note: note ?? null,
        updatedBy: actor.realAccount.id,
        updatedAt: new Date(),
      },
      {
        _id: newId("perm"),
        scope,
        subject: target,
        permission,
        effect,
        note: note ?? null,
        createdAt: new Date(),
        createdBy: actor.realAccount.id,
        updatedAt: new Date(),
        updatedBy: actor.realAccount.id,
      },
      session,
    );
  });

  await audit({
    req,
    actor,
    action: "permissions.override_set",
    severity: "critical",
    entityType: scope,
    entityId: target,
    metadata: { permission, effect, note: note ?? null, revision },
  });
  const snapshot = await currentOverrides();
  return json(req, snapshot);
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:permissions");
  const expected = expectedPermissionRevision(req);
  await readPermissionRevision();
  const body = await readJson(req);
  const reset = body.reset === true;
  const id = str(body, "id", { max: 120 });
  if (reset) {
    if (body.confirm !== "reset-permissions") {
      throw new ApiError("bad_request", "Resetting permissions requires confirmation.");
    }
  } else if (!id) {
    // Older clients may still send the original query-based remove shape.
    const url = new URL(req.url);
    const scope = url.searchParams.get("scope");
    const subject = url.searchParams.get("subject");
    const permission = url.searchParams.get("permission");
    if (!scope || !subject || !permission) {
      throw new ApiError("bad_request", "Provide an override id or confirm a complete reset.");
    }
    const row = await findMany<PermissionOverrideDoc>("permissionOverrides", { scope, subject, permission });
    if (!row[0]) throw new ApiError("not_found", "Permission override not found.");
    return removeOverrides(req, actor, expected, [row[0].id], false, { scope, subject, permission });
  }

  let targets: string[] = [];
  if (!reset && id) {
    const row = await findMany<PermissionOverrideDoc>("permissionOverrides", { _id: id });
    if (!row[0]) throw new ApiError("not_found", "Permission override not found.");
    targets = [id];
  }
  return removeOverrides(req, actor, expected, targets, reset, { reset });
});

async function removeOverrides(
  req: Request,
  actor: Awaited<ReturnType<typeof requireActor>>,
  expected: string,
  ids: string[],
  reset: boolean,
  metadata: Record<string, unknown>,
) {
  await withTransaction(async (session) => {
    await advancePermissionRevision(expected, actor.realAccount.id, session);
    if (reset) {
      await deleteManyDocs<PermissionOverrideDoc>("permissionOverrides", {}, session);
    } else if (ids[0]) {
      await deleteOneDoc<PermissionOverrideDoc>("permissionOverrides", { _id: ids[0] }, session);
    }
  });
  await audit({
    req,
    actor,
    action: reset ? "permissions.reset" : "permissions.override_removed",
    severity: "critical",
    entityType: "permission",
    entityId: ids[0] ?? null,
    metadata,
  });
  return json(req, await currentOverrides());
}
