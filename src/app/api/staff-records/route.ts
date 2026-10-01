import {
  findMany,
  insertDoc,
  updateById,
  withTransaction,
  type StaffRecordDoc,
} from "@/db";
import type { ClientSession } from "mongodb";
import { ApiError, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertCanActOnStaff, audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TYPES = ["note", "verbal_warning", "formal_warning", "final_warning", "commendation"] as const;
const SEVERITIES = ["low", "moderate", "high"] as const;

/** Full staff record store, including private records. */
export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:records");
  const url = new URL(req.url);
  const staffId = url.searchParams.get("staffId");
  const canSeePrivate = actor.permissions.has("view:records_private");
  // Without the management permission a caller only ever sees their own
  // staff-visible records (see GET /api/records).
  if (staffId && staffId !== actor.account.id && !canSeePrivate) {
    throw new ApiError("forbidden", "Missing required permission: view:records_private.");
  }
  const scope = staffId ?? (canSeePrivate ? null : actor.account.id);

  const rows = await findMany<StaffRecordDoc>(
    "staffRecords",
    {
      archivedAt: null,
      ...(scope ? { staffId: scope } : {}),
      ...(canSeePrivate ? {} : { visibility: "staff" }),
    },
    { sort: { createdAt: -1 } },
  );
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:records");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true })!;
  await assertCanActOnStaff(actor, staffId);
  const now = new Date();
  const row = await insertDoc<StaffRecordDoc>("staffRecords", {
    _id: newId("rec"),
    staffId,
    type: enumValue(body, "type", TYPES, true)!,
    severity: enumValue(body, "severity", SEVERITIES) ?? "low",
    visibility: enumValue(body, "visibility", ["private", "staff"] as const) ?? "private",
    title: str(body, "title", { required: true, max: 160 })!,
    body: str(body, "body", { max: 5000 }) ?? "",
    linkedRecordId: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "staff_records.created", severity: "high", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:records");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const title = str(body, "title", { max: 160 });
  const text = body.body !== undefined ? (str(body, "body", { max: 5000 }) ?? "") : undefined;
  const severity = body.severity !== undefined ? enumValue(body, "severity", SEVERITIES) : undefined;
  const row = await updateById("staffRecords", id, {
    ...(title ? { title } : {}),
    ...(text !== undefined ? { body: text } : {}),
    ...(severity !== undefined ? { severity } : {}),
    updatedAt: new Date(),
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "Record not found.");
  await audit({ req, actor, action: "staff_records.updated", severity: "moderate", entityId: id });
  return json(req, row);
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "delete:records");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const now = new Date();
  const archived = await withTransaction(async (session: ClientSession | undefined) => {
    const row = await updateById(
      "staffRecords",
      id,
      { archivedAt: now, updatedBy: actor.realAccount.id },
      session,
    );
    if (row?.linkedRecordId) {
      await updateById(
        "staffRecords",
        row.linkedRecordId,
        { archivedAt: now, updatedBy: actor.realAccount.id },
        session,
      );
    }
    return row;
  });
  if (!archived) throw new ApiError("not_found", "Record not found.");
  await audit({ req, actor, action: "staff_records.archived", severity: "high", entityId: id });
  return json(req, { ok: true });
});
