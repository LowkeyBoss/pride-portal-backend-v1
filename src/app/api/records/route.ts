import {
  findById,
  findMany,
  insertDoc,
  updateById,
  withTransaction,
  type StaffRecordDoc,
} from "@/db";
import type { ClientSession, Filter } from "mongodb";
import { ApiError, optionalDay, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertCanActOnStaff, audit, notifyStaff, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS = ["warning", "note", "commendation"] as const;
const WARNING_SEVERITIES = ["verbal", "documented", "final"] as const;
const PRIVATE_WARNING_TYPES: Record<(typeof WARNING_SEVERITIES)[number], { type: string; severity: string }> = {
  verbal: { type: "verbal_warning", severity: "low" },
  documented: { type: "formal_warning", severity: "moderate" },
  final: { type: "final_warning", severity: "high" },
};

function warningSeverityFromLegacy(row: StaffRecordDoc | (Omit<StaffRecordDoc, "_id"> & { id: string })) {
  if (row.severity === "verbal" || row.severity === "documented" || row.severity === "final") return row.severity;
  if (row.type === "verbal_warning") return "verbal";
  if (row.type === "formal_warning") return "documented";
  if (row.type === "final_warning") return "final";
  return null;
}

function publicRecord(row: Omit<StaffRecordDoc, "_id"> & { id: string }) {
  const kind = row.kind ?? (row.type.endsWith("_warning") ? "warning" : row.type);
  return {
    id: row.id,
    staffId: row.staffId,
    kind,
    severity: kind === "warning" ? warningSeverityFromLegacy(row) : null,
    title: row.title,
    body: row.body,
    status: row.status ?? (row.resolvedAt ? "resolved" : "open"),
    createdBy: row.createdBy,
    createdAt: new Date(row.createdAt).toISOString(),
    resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
    resolutionNote: row.resolutionNote ?? null,
    acknowledgedAt: row.acknowledgedAt ? new Date(row.acknowledgedAt).toISOString() : null,
    reviewAt: row.reviewAt ?? null,
    ...(row.linkedRecordId ? { recordId: row.linkedRecordId } : {}),
  };
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:records");
  const staffId = new URL(req.url).searchParams.get("staffId");
  const canSeeAll = actor.permissions.has("view:records_private");
  if (staffId && staffId !== actor.account.id && !canSeeAll) {
    throw new ApiError("forbidden", "Missing required permission: view:records_private.");
  }
  const scope = staffId ?? (canSeeAll ? null : actor.account.id);
  const filter: Filter<StaffRecordDoc> = {
    archivedAt: null,
    visibility: "staff",
    ...(scope ? { staffId: scope } : {}),
  };
  const rows = await findMany<StaffRecordDoc>("staffRecords", filter, { sort: { createdAt: -1, _id: -1 } });
  return json(req, { records: rows.map(publicRecord) });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:records");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true, max: 120 })!;
  await assertCanActOnStaff(actor, staffId);
  const kind = enumValue(body, "kind", KINDS, true)!;
  const severity = kind === "warning" ? enumValue(body, "severity", WARNING_SEVERITIES, true)! : null;
  const title = str(body, "title", { required: true, max: 160 })!;
  const text = str(body, "body", { required: true, max: 5000 })!;
  const reviewAt = optionalDay(body.reviewAt, "reviewAt");

  const created = await withTransaction(async (session: ClientSession | undefined) => {
    const now = new Date();
    const id = newId("rec");
    let linkedRecordId: string | null = null;
    if (kind === "warning") linkedRecordId = `pr-warn-${id}`;
    const row = await insertDoc<StaffRecordDoc>("staffRecords", {
      _id: id,
      staffId,
      type: kind,
      kind,
      severity: severity ?? "",
      visibility: "staff",
      title,
      body: text,
      status: "open",
      resolution: null,
      resolutionNote: null,
      resolvedBy: null,
      resolvedAt: null,
      acknowledgedAt: null,
      reviewAt,
      occurredAt: now,
      followUpAt: reviewAt,
      linkedRecordId,
      recordId: linkedRecordId,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    }, session);
    if (kind === "warning" && severity) {
      const mapped = PRIVATE_WARNING_TYPES[severity];
      await insertDoc<StaffRecordDoc>("staffRecords", {
        _id: linkedRecordId!,
        staffId,
        type: mapped.type,
        visibility: "private",
        severity: mapped.severity,
        title,
        body: text,
        description: text,
        status: "open",
        resolution: null,
        resolutionNote: null,
        resolvedBy: null,
        resolvedAt: null,
        acknowledgedAt: null,
        occurredAt: now,
        followUpAt: reviewAt,
        sourceWarningId: id,
        recordId: id,
        linkedRecordId: id,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.realAccount.id,
        updatedBy: actor.realAccount.id,
      }, session);
    }
    return row;
  });

  await recordActivity({
    staffId,
    kind: kind === "warning" ? "warning" : `record_${kind}`,
    message: kind === "warning" ? `Warning issued: ${title}` : `${kind} record created: ${title}`,
    actorId: actor.realAccount.id,
  });
  if (kind === "warning") {
    await notifyStaff({
      staffId,
      actorId: actor.realAccount.id,
      kind: "warning",
      title: "A warning was added to your record",
      body: title,
    });
  }
  await audit({ req, actor, action: "records.created", severity: kind === "warning" ? "high" : "moderate", entityType: "staff_record", entityId: created.id, metadata: { kind, severity } });
  return json(req, { record: publicRecord(created) }, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  // The body is parsed first (unparseable JSON is a 400 for anyone), but the
  // permission is decided from the peeked `action` before a single field is
  // validated: `acknowledge` belongs to the subject, every other action needs
  // manage:records, and a denied caller must see 403 rather than a schema 400.
  const body = await readJson(req);
  if (body.action !== "acknowledge") requirePermission(actor, "manage:records");
  const action = enumValue(body, "action", ["resolve", "acknowledge"] as const, true)!;
  const id = str(body, "id", { required: true, max: 120 })!;
  const row = await findById<StaffRecordDoc>("staffRecords", id);
  if (!row || row.visibility !== "staff" || row.archivedAt) throw new ApiError("not_found", "Record not found.");

  if (action === "acknowledge") {
    if (row.staffId !== actor.account.id) throw new ApiError("forbidden", "You may only acknowledge your own record.");
    if (!row.acknowledgedAt) {
      const now = new Date();
      await updateById("staffRecords", id, { acknowledgedAt: now, updatedAt: now, updatedBy: actor.realAccount.id });
      await audit({ req, actor, action: "records.acknowledged", severity: "low", entityType: "staff_record", entityId: id });
    }
    return json(req, { ok: true });
  }

  await assertCanActOnStaff(actor, row.staffId);
  if (row.resolvedAt) throw new ApiError("conflict", "Record is already resolved.");
  const resolutionNote = str(body, "resolutionNote", { required: true, max: 1000 })!;
  const now = new Date();
  await withTransaction(async (session) => {
    await updateById("staffRecords", id, {
      status: "resolved",
      resolution: resolutionNote,
      resolutionNote,
      resolvedBy: actor.realAccount.id,
      resolvedAt: now,
      updatedAt: now,
      updatedBy: actor.realAccount.id,
    }, session);
    if (row.linkedRecordId) {
      await updateById("staffRecords", row.linkedRecordId, {
        status: "resolved",
        resolution: resolutionNote,
        resolutionNote,
        resolvedBy: actor.realAccount.id,
        resolvedAt: now,
        updatedAt: now,
        updatedBy: actor.realAccount.id,
      }, session);
    }
  });
  await audit({ req, actor, action: "records.resolved", severity: "moderate", entityType: "staff_record", entityId: id });
  return json(req, { ok: true });
});
