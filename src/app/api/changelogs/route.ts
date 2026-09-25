import { desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { changelogs } from "@/db/schema";
import { ApiError, dateValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Entry = { type: string; text: string };

function parseEntries(raw: unknown): Entry[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new ApiError("bad_request", "`entries` must be an array.");
  return raw.map((e) => {
    const item = e as Record<string, unknown>;
    if (typeof item?.text !== "string") throw new ApiError("bad_request", "Each entry needs `text`.");
    return { type: typeof item.type === "string" ? item.type : "change", text: item.text };
  });
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:changelog");
  const rows = await db
    .select()
    .from(changelogs)
    .where(isNull(changelogs.archivedAt))
    .orderBy(desc(changelogs.releasedAt));
  // Bundles are preserved: each row keeps its grouped `entries` array.
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:changelog");
  const body = await readJson(req);
  const [row] = await db
    .insert(changelogs)
    .values({
      id: newId("chg"),
      version: str(body, "version", { required: true, max: 40 })!,
      title: str(body, "title", { required: true, max: 200 })!,
      body: str(body, "body", { max: 10000 }) ?? "",
      entries: parseEntries(body.entries),
      releasedAt: dateValue(body, "releasedAt") ?? new Date(),
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();
  await audit({ req, actor, action: "changelogs.created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:changelog");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: actor.realAccount.id };
  for (const key of ["version", "title", "body"]) {
    const v = str(body, key, { max: 10000 });
    if (v !== undefined) patch[key] = v;
  }
  if (body.entries !== undefined) patch.entries = parseEntries(body.entries);
  const [row] = await db.update(changelogs).set(patch).where(eq(changelogs.id, id)).returning();
  if (!row) throw new ApiError("not_found", "Changelog not found.");
  await audit({ req, actor, action: "changelogs.updated", severity: "low", entityId: id });
  return json(req, row);
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "delete:changelog");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const [row] = await db
    .update(changelogs)
    .set({ archivedAt: new Date(), updatedBy: actor.realAccount.id })
    .where(eq(changelogs.id, id))
    .returning();
  if (!row) throw new ApiError("not_found", "Changelog not found.");
  await audit({ req, actor, action: "changelogs.deleted", severity: "moderate", entityId: id });
  return json(req, { ok: true });
});
