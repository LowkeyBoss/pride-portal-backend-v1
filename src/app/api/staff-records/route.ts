import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { staffRecords } from "@/db/schema";
import { ApiError, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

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

  const rows = await db
    .select()
    .from(staffRecords)
    .where(
      and(
        isNull(staffRecords.archivedAt),
        staffId ? eq(staffRecords.staffId, staffId) : sql`true`,
        canSeePrivate ? sql`true` : eq(staffRecords.visibility, "staff"),
      ),
    )
    .orderBy(desc(staffRecords.createdAt));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:records");
  const body = await readJson(req);
  const [row] = await db
    .insert(staffRecords)
    .values({
      id: newId("rec"),
      staffId: str(body, "staffId", { required: true })!,
      type: enumValue(body, "type", TYPES, true)!,
      severity: enumValue(body, "severity", SEVERITIES) ?? "low",
      visibility: enumValue(body, "visibility", ["private", "staff"] as const) ?? "private",
      title: str(body, "title", { required: true, max: 160 })!,
      body: str(body, "body", { max: 5000 }) ?? "",
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();
  await audit({ req, actor, action: "staff_records.created", severity: "high", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:records");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const [row] = await db
    .update(staffRecords)
    .set({
      ...(str(body, "title", { max: 160 }) ? { title: str(body, "title")! } : {}),
      ...(body.body !== undefined ? { body: str(body, "body", { max: 5000 }) ?? "" } : {}),
      ...(body.severity !== undefined ? { severity: enumValue(body, "severity", SEVERITIES)! } : {}),
      updatedAt: new Date(),
      updatedBy: actor.realAccount.id,
    })
    .where(eq(staffRecords.id, id))
    .returning();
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
  const archived = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(staffRecords)
      .set({ archivedAt: now, updatedBy: actor.realAccount.id })
      .where(eq(staffRecords.id, id))
      .returning();
    if (row?.linkedRecordId) {
      await tx
        .update(staffRecords)
        .set({ archivedAt: now, updatedBy: actor.realAccount.id })
        .where(eq(staffRecords.id, row.linkedRecordId));
    }
    return row;
  });
  if (!archived) throw new ApiError("not_found", "Record not found.");
  await audit({ req, actor, action: "staff_records.archived", severity: "high", entityId: id });
  return json(req, { ok: true });
});
