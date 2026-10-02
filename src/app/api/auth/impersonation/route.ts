import { updateById } from "@/db";
import { ApiError, enumValue, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { canActOn, isRank } from "@/lib/permissions";
import { audit, getStaffOrThrow } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  if (actor.impersonating) throw new ApiError("conflict", "Impersonation cannot be nested.");
  requirePermission(actor, "use:impersonation");

  const body = await readJson(req);
  const targetId = str(body, "staffId", { required: true })!;
  const mode = enumValue(body, "mode", ["read_only", "master"] as const) ?? "read_only";
  if (mode === "master") requirePermission(actor, "use:master_impersonation");

  const target = await getStaffOrThrow(targetId);
  if (target.id === actor.realAccount.id) throw new ApiError("bad_request", "Cannot impersonate yourself.");
  // Archived or non-active staff are never valid targets: they cannot log in
  // themselves, so they must not be impersonatable either. getActor() already
  // ignores an archived target when resolving a running session — reject the
  // state up front instead of letting the impersonation silently no-op (or,
  // for a suspended-but-unarchived target, fully take effect).
  if (target.archivedAt || target.status !== "active") {
    throw new ApiError("conflict", "Cannot impersonate an archived or non-active staff member.");
  }
  const targetRank = isRank(target.rank) ? target.rank : "junior_mod";
  if (!canActOn(actor.rank, targetRank)) {
    throw new ApiError("forbidden", "Impersonation targets must be strictly lower rank.");
  }

  await updateById("staffSessions", actor.sessionId, {
    impersonatingId: target.id,
    impersonationMode: mode,
    impersonationStartedAt: new Date(),
  });

  await audit({
    req,
    actor,
    action: "auth.impersonation_started",
    severity: "critical",
    entityType: "staff",
    entityId: target.id,
    metadata: { mode },
  });

  return json(req, { ok: true, impersonating: { id: target.id }, impersonationMode: mode });
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  // Ending impersonation is always allowed, even in read-only mode.
  assertMutationAllowed(req, null);
  if (!actor.impersonating && !actor.invalidImpersonation) throw new ApiError("conflict", "Not currently impersonating.");

  await updateById("staffSessions", actor.sessionId, {
    impersonatingId: null,
    impersonationMode: null,
    impersonationStartedAt: null,
  });

  await audit({
    req,
    actor,
    action: "auth.impersonation_stopped",
    severity: "critical",
    entityType: "staff",
    entityId: actor.account.id,
  });
  return json(req, { ok: true });
});
