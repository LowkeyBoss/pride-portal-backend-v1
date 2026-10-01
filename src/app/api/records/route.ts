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
import { assertCanActOnStaff, audit, notifyStaff, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LEVELS = ["verbal", "documented", "final"] as const;

const WARNING_MAP: Record<(typeof LEVELS)[number], { type: string; severity: string }> = {
  verbal: { type: "verbal_warning", severity: "low" },
  documented: { type: "formal_warning", severity: "moderate" },
  final: { type: "final_warning", severity: "high" },
};

/** Warnings: staff-visible warning records paired with a private staff record. */
export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:records");
  const staffId = new URL(req.url).searchParams.get("staffId");
  // `view:records` (every rank) is "my own record". Reading someone else's —
  // or the whole team's — needs the management permission, exactly like
  // evaluations / training / requests / activity.
  const canSeeAll = actor.permissions.has("view:records_private");
  if (staffId && staffId !== actor.account.id && !canSeeAll) {
    throw new ApiError("forbidden", "Missing required permission: view:records_private.");
  }
  const scope = staffId ?? (canSeeAll ? null : actor.account.id);
  const rows = await findMany<StaffRecordDoc>(
    "staffRecords",
    { archivedAt: null, visibility: "staff", ...(scope ? { staffId: scope } : {}) },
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
  const level = enumValue(body, "level", LEVELS, true)!;
  const title = str(body, "title", { required: true, max: 160 })!;
  const text = str(body, "body", { max: 5000 }) ?? "";
  const mapped = WARNING_MAP[level];
  await assertCanActOnStaff(actor, staffId);

  // The warning and its private counterpart are created atomically so one can
  // never exist without the other.
  const warning = await withTransaction(async (session: ClientSession | undefined) => {
    const now = new Date();
    const warningId = newId("rec");
    const privateId = newId("rec");
    const row = await insertDoc<StaffRecordDoc>(
      "staffRecords",
      {
        _id: warningId,
        staffId,
        type: mapped.type,
        severity: mapped.severity,
        visibility: "staff",
        title,
        body: text,
        linkedRecordId: privateId,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.realAccount.id,
        updatedBy: actor.realAccount.id,
      },
      session,
    );
    await insertDoc<StaffRecordDoc>(
      "staffRecords",
      {
        _id: privateId,
        staffId,
        type: mapped.type,
        severity: mapped.severity,
        visibility: "private",
        title: `[private] ${title}`,
        body: text,
        linkedRecordId: warningId,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.realAccount.id,
        updatedBy: actor.realAccount.id,
      },
      session,
    );
    return row;
  });

  await recordActivity({
    staffId,
    kind: "warning",
    message: `${level} warning issued: ${title}`,
    actorId: actor.realAccount.id,
  });
  await notifyStaff({
    staffId,
    actorId: actor.realAccount.id,
    kind: "warning",
    title: "A warning was added to your record",
    body: title,
  });
  await audit({ req, actor, action: "records.warning_issued", severity: "high", entityType: "staff_record", entityId: warning.id, metadata: { level } });
  return json(req, warning, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:records");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const title = str(body, "title", { max: 160 });
  const text = str(body, "body", { max: 5000 });
  const row = await updateById("staffRecords", id, {
    ...(title ? { title } : {}),
    ...(text !== undefined ? { body: text } : {}),
    updatedAt: new Date(),
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "Record not found.");
  await audit({ req, actor, action: "records.updated", severity: "moderate", entityId: id });
  return json(req, row);
});
