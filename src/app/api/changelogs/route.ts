import { findMany, insertDoc, updateById, type ChangelogDoc } from "@/db";
import { ApiError, dateValue, DOCUMENT_BODY_LIMIT, json, newId, readJson, str } from "@/lib/http";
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
  if (raw.length > 200) throw new ApiError("bad_request", "Too many entries (max 200).");
  return raw.map((e) => {
    const item = e as Record<string, unknown>;
    if (typeof item?.text !== "string") throw new ApiError("bad_request", "Each entry needs `text`.");
    if (item.text.length > 2000) throw new ApiError("bad_request", "Entry `text` is too long.");
    return { type: typeof item.type === "string" ? item.type.slice(0, 40) : "change", text: item.text };
  });
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:changelog");
  const rows = await findMany<ChangelogDoc>(
    "changelogs",
    { archivedAt: null },
    { sort: { releasedAt: -1 } },
  );
  // Bundles are preserved: each row keeps its grouped `entries` array.
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:changelog");
  const body = await readJson(req, DOCUMENT_BODY_LIMIT);
  const now = new Date();
  const row = await insertDoc<ChangelogDoc>("changelogs", {
    _id: newId("chg"),
    version: str(body, "version", { required: true, max: 40 })!,
    title: str(body, "title", { required: true, max: 200 })!,
    body: str(body, "body", { max: 10000 }) ?? "",
    entries: parseEntries(body.entries),
    releasedAt: dateValue(body, "releasedAt") ?? now,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "changelogs.created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:changelog");
  const body = await readJson(req, DOCUMENT_BODY_LIMIT);
  const id = str(body, "id", { required: true })!;
  const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: actor.realAccount.id };
  for (const key of ["version", "title", "body"]) {
    const v = str(body, key, { max: 10000 });
    if (v !== undefined) patch[key] = v;
  }
  if (body.entries !== undefined) patch.entries = parseEntries(body.entries);
  const row = await updateById("changelogs", id, patch);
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
  const row = await updateById("changelogs", id, {
    archivedAt: new Date(),
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "Changelog not found.");
  await audit({ req, actor, action: "changelogs.deleted", severity: "moderate", entityId: id });
  return json(req, { ok: true });
});
