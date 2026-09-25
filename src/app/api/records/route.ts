import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { staffRecords } from "@/db/schema";
import { ApiError, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit, recordActivity } from "@/lib/services";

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
  const rows = await db
    .select()
    .from(staffRecords)
    .where(
      and(
        isNull(staffRecords.archivedAt),
        eq(staffRecords.visibility, "staff"),
        staffId ? eq(staffRecords.staffId, staffId) : sql`true`,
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
  const staffId = str(body, "staffId", { required: true })!;
  const level = enumValue(body, "level", LEVELS, true)!;
  const title = str(body, "title", { required: true, max: 160 })!;
  const text = str(body, "body", { max: 5000 }) ?? "";
  const mapped = WARNING_MAP[level];

  const result = await db.transaction(async (tx) => {
    const warningId = newId("rec");
    const privateId = newId("rec");
    const [warning] = await tx
      .insert(staffRecords)
      .values({
        id: warningId,
        staffId,
        type: mapped.type,
        severity: mapped.severity,
        visibility: "staff",
        title,
        body: text,
        linkedRecordId: privateId,
        createdBy: actor.realAccount.id,
        updatedBy: actor.realAccount.id,
      })
      .returning();
    await tx.insert(staffRecords).values({
      id: privateId,
      staffId,
      type: mapped.type,
      severity: mapped.severity,
      visibility: "private",
      title: `[private] ${title}`,
      body: text,
      linkedRecordId: warningId,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    });
    return warning;
  });

  await recordActivity({
    staffId,
    kind: "warning",
    message: `${level} warning issued: ${title}`,
    actorId: actor.realAccount.id,
  });
  await audit({ req, actor, action: "records.warning_issued", severity: "high", entityType: "staff_record", entityId: result.id, metadata: { level } });
  return json(req, result, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:records");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const title = str(body, "title", { max: 160 });
  const text = str(body, "body", { max: 5000 });
  const [row] = await db
    .update(staffRecords)
    .set({
      ...(title ? { title } : {}),
      ...(text !== undefined ? { body: text } : {}),
      updatedAt: new Date(),
      updatedBy: actor.realAccount.id,
    })
    .where(eq(staffRecords.id, id))
    .returning();
  if (!row) throw new ApiError("not_found", "Record not found.");
  await audit({ req, actor, action: "records.updated", severity: "moderate", entityId: id });
  return json(req, row);
});
