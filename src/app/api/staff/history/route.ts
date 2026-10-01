import { findMany, insertDoc, updateById, type StaffHistoryDoc } from "@/db";
import { ApiError, dateValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertStaffExists, audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  const staffId = new URL(req.url).searchParams.get("staffId");
  if (!staffId) throw new ApiError("bad_request", "`staffId` is required.");
  if (staffId !== actor.account.id) requirePermission(actor, "view:staff_history");

  const rows = await findMany<StaffHistoryDoc>(
    "staffHistory",
    { staffId, archivedAt: null },
    { sort: { occurredAt: -1 } },
  );
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:staff_history");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true })!;
  await assertStaffExists(staffId);
  const id = newId("hist");
  const now = new Date();
  const row = await insertDoc<StaffHistoryDoc>("staffHistory", {
    _id: id,
    staffId,
    kind: str(body, "kind", { required: true, max: 40 })!,
    fromValue: str(body, "fromValue", { max: 120 }) ?? null,
    toValue: str(body, "toValue", { max: 120 }) ?? null,
    reason: str(body, "reason", { max: 1000 }) ?? null,
    occurredAt: dateValue(body, "occurredAt") ?? now,
    archivedAt: null,
    createdAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: null,
  });
  await audit({ req, actor, action: "staff_history.created", severity: "moderate", entityId: id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:staff_history");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const reason = str(body, "reason", { max: 1000 });
  const row = await updateById("staffHistory", id, {
    ...(reason !== undefined ? { reason } : {}),
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "History entry not found.");
  await audit({ req, actor, action: "staff_history.updated", severity: "moderate", entityId: id });
  return json(req, row);
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:staff_history");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const row = await updateById("staffHistory", id, {
    archivedAt: new Date(),
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "History entry not found.");
  await audit({ req, actor, action: "staff_history.archived", severity: "high", entityId: id });
  return json(req, { ok: true });
});
