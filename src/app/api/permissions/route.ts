import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { permissionOverrides } from "@/db/schema";
import { ApiError, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import {
  BASELINE_PERMISSIONS,
  isKnownPermission,
  isRank,
  OWNER_ONLY,
  PERMISSION_CATALOG,
  RANKS,
} from "@/lib/permissions";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:permissions");
  const rows = await db.select().from(permissionOverrides);
  return json(req, {
    catalog: PERMISSION_CATALOG,
    ownerOnly: OWNER_ONLY,
    ranks: RANKS,
    baseline: BASELINE_PERMISSIONS,
    overrides: rows,
  });
});

export const PUT = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:permissions"); // Owner-only
  const body = await readJson(req);
  const scope = enumValue(body, "scope", ["rank", "user"] as const, true)!;
  const subject = str(body, "subject", { required: true })!;
  const permission = str(body, "permission", { required: true })!;
  const effect = enumValue(body, "effect", ["allow", "deny"] as const, true)!;

  if (!isKnownPermission(permission)) throw new ApiError("bad_request", "Unknown permission key.");
  if (OWNER_ONLY.includes(permission)) {
    throw new ApiError("forbidden", "Owner-only permissions cannot be delegated or overridden.");
  }
  if (scope === "rank" && !isRank(subject)) throw new ApiError("bad_request", "Unknown rank.");

  const [row] = await db
    .insert(permissionOverrides)
    .values({ id: newId("perm"), scope, subject, permission, effect, createdBy: actor.realAccount.id })
    .onConflictDoUpdate({
      target: [permissionOverrides.scope, permissionOverrides.subject, permissionOverrides.permission],
      set: { effect, createdBy: actor.realAccount.id },
    })
    .returning();

  await audit({
    req,
    actor,
    action: "permissions.override_set",
    severity: "critical",
    entityType: scope,
    entityId: subject,
    metadata: { permission, effect },
  });
  return json(req, row);
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:permissions");
  const url = new URL(req.url);
  const scope = url.searchParams.get("scope");
  const subject = url.searchParams.get("subject");
  const permission = url.searchParams.get("permission");
  if (!scope || !subject || !permission) {
    throw new ApiError("bad_request", "`scope`, `subject` and `permission` are required.");
  }
  await db
    .delete(permissionOverrides)
    .where(
      and(
        eq(permissionOverrides.scope, scope),
        eq(permissionOverrides.subject, subject),
        eq(permissionOverrides.permission, permission),
      ),
    );
  await audit({
    req,
    actor,
    action: "permissions.override_removed",
    severity: "critical",
    entityType: scope,
    entityId: subject,
    metadata: { permission },
  });
  return json(req, { ok: true });
});
