import { optionalDay } from "@/lib/http";
import {
  deleteOneDoc,
  findById,
  findMany,
  insertDoc,
  updateById,
  withTransaction,
  type StaffRecord,
  type StaffRecordDoc,
} from "@/db";
import type { ClientSession, Filter } from "mongodb";
import {
  ApiError,
  dateValue,
  enumValue,
  escapeRegex,
  json,
  newId,
  readJson,
  str,
} from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertCanActOnStaff, assertStaffExists, audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TYPES = [
  "verbal_warning",
  "formal_warning",
  "written_warning",
  "final_warning",
  "other_warning",
  "task_assigned",
  "task_completed",
  "missed_task",
  "overdue_task",
  "performance_concern",
  "performance_improvement",
  "conduct_concern",
  "policy_concern",
  "attendance_concern",
  "activity_concern",
  "probation",
  "suspension",
  "demotion_restriction",
  "administrative_action",
  "recognition",
  "other_record",
] as const;
const SEVERITIES = ["low", "moderate", "high", "critical"] as const;
const STATUSES = ["open", "resolved", "archived"] as const;

function recordDto(row: StaffRecord, notes: boolean) {
  const status = row.archivedAt ? "archived" : row.status === "resolved" || row.resolvedAt ? "resolved" : "open";
  const occurredAt = row.occurredAt ?? row.createdAt;
  return {
    id: row.id,
    staffId: row.staffId,
    type: row.type,
    title: row.title,
    severity: row.severity,
    description: row.description ?? row.body ?? "",
    occurredAt: new Date(occurredAt).toISOString(),
    createdBy: row.createdBy,
    status,
    resolution: row.resolution ?? row.resolutionNote ?? null,
    resolvedBy: row.resolvedBy ?? null,
    resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
    archivedAt: row.archivedAt ? new Date(row.archivedAt).toISOString() : null,
    followUpAt: row.followUpAt ?? null,
    ...(notes ? { internalNotes: row.internalNotes ?? "" } : {}),
    ...(row.sourceWarningId ? { sourceWarningId: row.sourceWarningId } : {}),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function parseInput(body: Record<string, unknown>) {
  const staffId = str(body, "staffId", { required: true, max: 120 })!;
  const type = enumValue(body, "type", TYPES, true)!;
  const title = str(body, "title", { required: true, max: 160 })!;
  const severity = enumValue(body, "severity", SEVERITIES, true)!;
  const description = str(body, "description", { required: true, max: 5000 })!;
  const occurredAt = dateValue(body, "occurredAt");
  if (!occurredAt) throw new ApiError("bad_request", "`occurredAt` is required.");
  const followUpAt = optionalDay(body.followUpAt, "followUpAt");
  const internalNotes = str(body, "internalNotes", { max: 5000 }) ?? "";
  return { staffId, type, title, severity, description, occurredAt, followUpAt, internalNotes };
}

/** Restricted internal records; public/member-facing warnings live at /records. */
export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:records_private");
  const url = new URL(req.url);
  const staffId = url.searchParams.get("staffId")?.trim();
  const type = url.searchParams.get("type")?.trim();
  const status = url.searchParams.get("status")?.trim();
  const q = url.searchParams.get("q")?.trim();

  if (staffId && staffId !== "all") await assertStaffExists(staffId);
  if (type && type !== "all" && !(TYPES as readonly string[]).includes(type)) {
    throw new ApiError("bad_request", "`type` is invalid.");
  }
  if (status && status !== "all" && !(STATUSES as readonly string[]).includes(status)) {
    throw new ApiError("bad_request", "`status` is invalid.");
  }

  const clauses: Filter<StaffRecordDoc>[] = [{ visibility: "private" }];
  if (staffId && staffId !== "all") clauses.push({ staffId });
  if (type && type !== "all") clauses.push({ type });
  if (status === "archived") clauses.push({ archivedAt: { $ne: null } });
  else if (status === "resolved") clauses.push({ archivedAt: null, status: "resolved" });
  else if (status === "open") clauses.push({ archivedAt: null, $or: [{ status: "open" }, { status: { $exists: false } }] });
  if (q) {
    const expression = { $regex: escapeRegex(q), $options: "i" };
    clauses.push({ $or: [{ title: expression }, { description: expression }, { body: expression }, ...(actor.permissions.has("view:staff_notes") ? [{ internalNotes: expression }] : []), { type: expression }] });
  }
  const rows = await findMany<StaffRecordDoc>(
    "staffRecords",
    { $and: clauses },
    { sort: { occurredAt: -1, createdAt: -1, _id: -1 } },
  );
  return json(req, { records: rows.map(row => recordDto(row, actor.permissions.has("view:staff_notes"))) });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:records");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true, max: 120 })!;
  await assertCanActOnStaff(actor, staffId);
  const input = parseInput(body);
  const now = new Date();
  const row = await insertDoc<StaffRecordDoc>("staffRecords", {
    _id: newId("rec"),
    staffId: input.staffId,
    type: input.type,
    kind: "internal",
    visibility: "private",
    severity: input.severity,
    title: input.title,
    body: input.description,
    description: input.description,
    status: "open",
    resolution: null,
    resolutionNote: null,
    resolvedBy: null,
    resolvedAt: null,
    acknowledgedAt: null,
    occurredAt: input.occurredAt,
    followUpAt: input.followUpAt,
    internalNotes: input.internalNotes,
    sourceWarningId: null,
    recordId: null,
    linkedRecordId: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "staff_records.created", severity: input.severity === "critical" ? "high" : "moderate", entityType: "staff_record", entityId: row.id, metadata: { type: input.type, staffId: input.staffId } });
  return json(req, { record: recordDto(row, actor.permissions.has("view:staff_notes")) }, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "view:records_private");
  const body = await readJson(req);
  const action = enumValue(body, "action", ["edit", "resolve", "archive", "restore"] as const, true)!;
  const id = str(body, "id", { required: true, max: 120 })!;
  const row = await findById<StaffRecordDoc>("staffRecords", id);
  if (!row || row.visibility !== "private") throw new ApiError("not_found", "Internal record not found.");
  await assertCanActOnStaff(actor, row.staffId);

  const now = new Date();
  let updated: StaffRecord | null;
  if (action === "edit") {
    requirePermission(actor, "manage:records");
    const input = parseInput(body);
    if (input.staffId !== row.staffId) {
      throw new ApiError("bad_request", "An internal record cannot be reassigned to another staff member.");
    }
    updated = await updateById<StaffRecordDoc>("staffRecords", id, {
      type: input.type,
      title: input.title,
      severity: input.severity,
      description: input.description,
      body: input.description,
      occurredAt: input.occurredAt,
      followUpAt: input.followUpAt,
      internalNotes: input.internalNotes,
      updatedAt: now,
      updatedBy: actor.realAccount.id,
    });
  } else if (action === "resolve") {
    requirePermission(actor, "manage:records");
    if (row.archivedAt) throw new ApiError("conflict", "Restore the record before resolving it.");
    const resolution = str(body, "resolution", { required: true, max: 5000 })!;
    updated = await withTransaction(async (session: ClientSession | undefined) => {
      const changed = await updateById<StaffRecordDoc>("staffRecords", id, {
        status: "resolved",
        resolution,
        resolutionNote: resolution,
        resolvedBy: actor.realAccount.id,
        resolvedAt: now,
        updatedAt: now,
        updatedBy: actor.realAccount.id,
      }, session);
      if (row.linkedRecordId) {
        await updateById<StaffRecordDoc>("staffRecords", row.linkedRecordId, {
          status: "resolved",
          resolution,
          resolutionNote: resolution,
          resolvedBy: actor.realAccount.id,
          resolvedAt: now,
          updatedAt: now,
          updatedBy: actor.realAccount.id,
        }, session);
      }
      return changed;
    });
  } else {
    requirePermission(actor, "delete:records");
    const archive = action === "archive";
    if (archive && row.archivedAt) throw new ApiError("conflict", "The record is already archived.");
    if (!archive && !row.archivedAt) throw new ApiError("conflict", "The record is not archived.");
    updated = await withTransaction(async (session: ClientSession | undefined) => {
      const changed = await updateById<StaffRecordDoc>("staffRecords", id, {
        archivedAt: archive ? now : null,
        status: archive ? "archived" : "open",
        updatedAt: now,
        updatedBy: actor.realAccount.id,
      }, session);
      if (row.linkedRecordId) {
        await updateById<StaffRecordDoc>("staffRecords", row.linkedRecordId, {
          archivedAt: archive ? now : null,
          ...(archive ? { status: "archived" } : { status: "open" }),
          updatedAt: now,
          updatedBy: actor.realAccount.id,
        }, session);
      }
      return changed;
    });
  }
  if (!updated) throw new ApiError("not_found", "Internal record not found.");
  await audit({ req, actor, action: `staff_records.${action}`, severity: action === "archive" || action === "resolve" ? "high" : "moderate", entityType: "staff_record", entityId: id });
  return json(req, { record: recordDto(updated, actor.permissions.has("view:staff_notes")) });
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "delete:records");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const row = await findById<StaffRecordDoc>("staffRecords", id);
  if (!row || row.visibility !== "private") throw new ApiError("not_found", "Internal record not found.");
  await assertCanActOnStaff(actor, row.staffId);

  await withTransaction(async (session: ClientSession | undefined) => {
    await deleteOneDoc<StaffRecordDoc>("staffRecords", { _id: id }, session);
    // Warning mirrors are a pair: removing the internal side also removes the
    // member-visible side so a warning can never remain without its mirror.
    if (row.linkedRecordId) {
      await deleteOneDoc<StaffRecordDoc>("staffRecords", { _id: row.linkedRecordId }, session);
    }
  });
  await audit({ req, actor, action: "staff_records.deleted", severity: "critical", entityType: "staff_record", entityId: id });
  return json(req, { ok: true });
});
