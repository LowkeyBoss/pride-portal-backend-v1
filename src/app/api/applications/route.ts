import { asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { applications } from "@/db/schema";
import { ApiError, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Field = { key: string; label: string; type: string; required?: boolean };

function parseForm(raw: unknown): Field[] {
  if (!Array.isArray(raw)) throw new ApiError("bad_request", "`form` must be an array of fields.");
  return raw.map((f) => {
    const field = f as Record<string, unknown>;
    if (typeof field.key !== "string" || typeof field.label !== "string") {
      throw new ApiError("bad_request", "Each form field needs `key` and `label`.");
    }
    return {
      key: field.key,
      label: field.label,
      type: typeof field.type === "string" ? field.type : "text",
      required: Boolean(field.required),
    };
  });
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:applications");
  const rows = await db
    .select()
    .from(applications)
    .where(isNull(applications.archivedAt))
    .orderBy(asc(applications.title));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:applications");
  const body = await readJson(req);
  const slug = str(body, "slug", { required: true, max: 80 })!.toLowerCase();
  const [existing] = await db.select().from(applications).where(eq(applications.slug, slug));
  if (existing) throw new ApiError("conflict", "An application with that slug already exists.");
  const [row] = await db
    .insert(applications)
    .values({
      id: newId("app"),
      slug,
      title: str(body, "title", { required: true, max: 200 })!,
      description: str(body, "description", { max: 5000 }) ?? "",
      status: enumValue(body, "status", ["open", "closed"] as const) ?? "closed",
      form: parseForm(body.form ?? []),
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();
  await audit({ req, actor, action: "applications.created", severity: "moderate", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:applications");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: actor.realAccount.id };
  const title = str(body, "title", { max: 200 });
  if (title) patch.title = title;
  const description = str(body, "description", { max: 5000 });
  if (description !== undefined) patch.description = description;
  const status = enumValue(body, "status", ["open", "closed"] as const);
  if (status) patch.status = status;
  // Editing `form` only affects future submissions; existing snapshots are immutable.
  if (body.form !== undefined) patch.form = parseForm(body.form);

  const [row] = await db.update(applications).set(patch).where(eq(applications.id, id)).returning();
  if (!row) throw new ApiError("not_found", "Application not found.");
  await audit({ req, actor, action: "applications.updated", severity: "moderate", entityId: id });
  return json(req, row);
});
