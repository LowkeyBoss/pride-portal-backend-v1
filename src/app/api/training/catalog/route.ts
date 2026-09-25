import { asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { trainingModules } from "@/db/schema";
import { ApiError, boolValue, intValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:training");
  const rows = await db
    .select()
    .from(trainingModules)
    .where(isNull(trainingModules.archivedAt))
    .orderBy(asc(trainingModules.orderIndex), asc(trainingModules.title));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:training_catalog");
  const body = await readJson(req);
  const slug = str(body, "slug", { required: true, max: 80 })!.toLowerCase();
  const [existing] = await db.select().from(trainingModules).where(eq(trainingModules.slug, slug));
  if (existing) throw new ApiError("conflict", "A module with that slug already exists.");
  const [row] = await db
    .insert(trainingModules)
    .values({
      id: newId("mod"),
      slug,
      title: str(body, "title", { required: true, max: 160 })!,
      summary: str(body, "summary", { max: 500 }) ?? "",
      body: str(body, "body", { max: 50000 }) ?? "",
      category: str(body, "category", { max: 60 }) ?? "general",
      required: boolValue(body, "required") ?? false,
      minutes: intValue(body, "minutes") ?? 15,
      orderIndex: intValue(body, "orderIndex") ?? 0,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();
  await audit({ req, actor, action: "training_catalog.created", severity: "moderate", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:training_catalog");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: actor.realAccount.id };
  for (const key of ["title", "summary", "body", "category"]) {
    const v = str(body, key, { max: 50000 });
    if (v !== undefined) patch[key] = v;
  }
  const required = boolValue(body, "required");
  if (required !== undefined) patch.required = required;
  const minutes = intValue(body, "minutes");
  if (minutes !== undefined) patch.minutes = minutes;
  const orderIndex = intValue(body, "orderIndex");
  if (orderIndex !== undefined) patch.orderIndex = orderIndex;

  const [row] = await db.update(trainingModules).set(patch).where(eq(trainingModules.id, id)).returning();
  if (!row) throw new ApiError("not_found", "Module not found.");
  await audit({ req, actor, action: "training_catalog.updated", severity: "low", entityId: id });
  return json(req, row);
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:training_catalog");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const [row] = await db
    .update(trainingModules)
    .set({ archivedAt: new Date(), updatedBy: actor.realAccount.id })
    .where(eq(trainingModules.id, id))
    .returning();
  if (!row) throw new ApiError("not_found", "Module not found.");
  await audit({ req, actor, action: "training_catalog.archived", severity: "moderate", entityId: id });
  return json(req, { ok: true });
});
