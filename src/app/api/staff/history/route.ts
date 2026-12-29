import { calendarDay } from "@/lib/http";
import { temporalKey } from "@/lib/dates";
import {
  deleteOneDoc,
  findById,
  findMany,
  insertDoc,
  updateById,
  type StaffHistory,
  type StaffHistoryDoc,
} from "@/db";
import type { Filter } from "mongodb";
import { ApiError, boolValue, dateValue, escapeRegex, json, newId, nullableStr, readJson, safeJsonObject, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertCanActOnStaff, assertStaffExists, audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function shape(row: StaffHistory) {
  return {
    id: row.id,
    staffId: row.staffId,
    actorId: row.createdBy ?? null,
    type: row.type ?? row.kind,
    from: row.fromValue ?? null,
    to: row.toValue ?? null,
    note: row.reason ?? "",
    date: row.eventDate ?? row.occurredAt?.toISOString() ?? "",
    ...(row.title !== undefined ? { title: row.title } : {}),
    ...(row.description !== undefined ? { description: row.description } : {}),
    ...(row.icon !== undefined ? { icon: row.icon } : {}),
    ...(row.timeKnown !== undefined ? { timeKnown: row.timeKnown } : {}),
    ...(row.reference !== undefined ? { reference: row.reference } : {}),
    ...(row.metadata !== undefined ? { metadata: row.metadata } : {}),
    archivedAt: row.archivedAt ? new Date(row.archivedAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
  };
}

function parseHistoryInput(body: Record<string, unknown>) {
  const staffId = str(body, "staffId", { required: true, max: 120 })!;
  const type = str(body, "type", { required: true, max: 50 })!;
  if (!/^[A-Za-z][A-Za-z0-9_:-]*$/.test(type)) throw new ApiError("bad_request", "`type` is invalid.");
  const title = str(body, "title", { required: true, max: 160 })!;
  const description = str(body, "description", { required: true, max: 5000 })!;
  const icon = str(body, "icon", { required: true, max: 60 })!;
  const date = body.timeKnown === false ? calendarDay(body.date, "date") : dateValue(body, "date");
  if (!date) throw new ApiError("bad_request", "`date` is required.");
  const timeKnown = boolValue(body, "timeKnown");
  if (timeKnown === undefined) throw new ApiError("bad_request", "`timeKnown` is required.");
  const reference = nullableStr(body, "reference", 500);
  const metadata = body.metadata === undefined || body.metadata === null
    ? null
    : safeJsonObject(body.metadata, "metadata", { maxBytes: 10_000, maxDepth: 5, maxKeys: 100 });
  return { staffId, type, title, description, icon, date, timeKnown, reference: reference ?? null, metadata };
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  const url = new URL(req.url);
  const staffId = url.searchParams.get("staffId");
  if (staffId) {
    if (staffId !== actor.realAccount.id || actor.impersonating) requirePermission(actor, "view:staff_history");
    await assertStaffExists(staffId);
  } else {
    requirePermission(actor, "view:staff_history");
  }
  const includeArchived = ["1", "true"].includes((url.searchParams.get("includeArchived") ?? "").toLowerCase());
  if (includeArchived) requirePermission(actor, "manage:staff_history");
  const type = url.searchParams.get("type");
  const q = url.searchParams.get("q")?.trim();
  const clauses: Filter<StaffHistoryDoc>[] = [];
  if (!actor.permissions.has("view:staff_notes")) clauses.push({ kind: { $nin: ["standing", "status", "promotion", "demotion"] } });
  if (actor.rank !== "owner") clauses.push({ toValue: { $ne: "terminated" } });
  if (staffId) clauses.push({ staffId });
  if (!includeArchived) clauses.push({ archivedAt: null });
  if (type && type !== "all") clauses.push({ $or: [{ type }, { kind: type }] });
  if (q) {
    const expression = { $regex: escapeRegex(q), $options: "i" };
    clauses.push({ $or: [
      { type: expression }, { kind: expression }, { title: expression },
      { description: expression }, { reason: expression },
    ] });
  }
  const filter: Filter<StaffHistoryDoc> = clauses.length ? { $and: clauses } : {};
  const rows = await findMany<StaffHistoryDoc>("staffHistory", filter, { sort: { occurredAt: -1, _id: -1 } });
  return json(req, { history: rows.map(shape).sort((a,b) => temporalKey(b.date).localeCompare(temporalKey(a.date))) });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:staff_history");
  const body = await readJson(req);
  const input = parseHistoryInput(body);
  await assertCanActOnStaff(actor, input.staffId);
  const now = new Date();
  const row = await insertDoc<StaffHistoryDoc>("staffHistory", {
    _id: newId("hist"),
    staffId: input.staffId,
    kind: input.type,
    type: input.type,
    fromValue: null,
    toValue: null,
    reason: input.description,
    title: input.title,
    description: input.description,
    icon: input.icon,
    timeKnown: input.timeKnown,
    reference: input.reference,
    metadata: input.metadata,
    eventDate: typeof input.date === "string" ? input.date : null,
    occurredAt: input.date instanceof Date ? input.date : null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "staff_history.created", severity: "moderate", entityType: "staff_history", entityId: row.id });
  return json(req, { event: shape(row) }, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:staff_history");
  const body = await readJson(req);
  const action = str(body, "action", { required: true, max: 20 })!;
  const id = str(body, "id", { required: true, max: 120 })!;
  const existing = await findById<StaffHistoryDoc>("staffHistory", id);
  if (!existing) throw new ApiError("not_found", "History event not found.");
  if (existing.toValue === "terminated") throw new ApiError("forbidden", "Termination history is immutable.");
  await assertCanActOnStaff(actor, existing.staffId);
  const now = new Date();
  let updated: StaffHistory | null;
  if (action === "edit") {
    const input = parseHistoryInput(body);
    if (input.staffId !== existing.staffId) throw new ApiError("bad_request", "A history event cannot be reassigned to another staff member.");
    updated = await updateById<StaffHistoryDoc>("staffHistory", id, {
      kind: input.type,
      type: input.type,
      title: input.title,
      description: input.description,
      reason: input.description,
      icon: input.icon,
      timeKnown: input.timeKnown,
      reference: input.reference,
      metadata: input.metadata,
      ...(input.date instanceof Date ? { occurredAt: input.date, eventDate: null } : { eventDate: input.date, occurredAt: null }),
      updatedAt: now,
      updatedBy: actor.realAccount.id,
    });
  } else if (action === "archive" || action === "restore") {
    updated = await updateById<StaffHistoryDoc>("staffHistory", id, {
      archivedAt: action === "archive" ? now : null,
      updatedAt: now,
      updatedBy: actor.realAccount.id,
    });
  } else {
    throw new ApiError("bad_request", "`action` must be edit, archive or restore.");
  }
  if (!updated) throw new ApiError("not_found", "History event not found.");
  await audit({ req, actor, action: `staff_history.${action}`, severity: action === "archive" ? "high" : "moderate", entityType: "staff_history", entityId: id });
  return json(req, { event: shape(updated) });
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:staff_history");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const existing = await findById<StaffHistoryDoc>("staffHistory", id);
  if (!existing) throw new ApiError("not_found", "History event not found.");
  if (existing.toValue === "terminated") throw new ApiError("forbidden", "Termination history is immutable.");
  await assertCanActOnStaff(actor, existing.staffId);
  const deleted = await deleteOneDoc<StaffHistoryDoc>("staffHistory", { _id: id });
  if (!deleted) throw new ApiError("not_found", "History event not found.");
  await audit({ req, actor, action: "staff_history.deleted", severity: "critical", entityType: "staff_history", entityId: id });
  return json(req, { ok: true });
});
