import { optionalDay } from "@/lib/http";
import { parseInstant, temporalKey } from "@/lib/dates";
import { findMany, findById, insertDoc, findOneAndUpdateGet, withTransaction, type ChangelogDoc } from "@/db";
import type { Filter } from "mongodb";
import { ApiError, DOCUMENT_BODY_LIMIT, json, newId, readJson } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requireOwner, requirePermission } from "@/lib/auth";
import { writeAudit } from "@/lib/services";
import { CHANGELOG_CATEGORIES, changelogDto, type ChangelogCategory, type ChangelogStatus } from "@/lib/changelog-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const INPUT_FIELDS = new Set([
  "title", "category", "description", "recordedAt", "precision", "version", "build", "author", "source", "status", "sections",
]);
const STATUSES = ["draft", "published", "archived"] as const;
const PRECISIONS = ["time", "date"] as const;

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:changelog");
  const manage = hasManagePermission(actor);
  const filter: Filter<ChangelogDoc> = manage
    ? {}
    : { $or: [{ status: "published" }, { status: { $exists: false }, archivedAt: null }] };
  filter.deletedAt = null;
  if (!manage) filter.archivedAt = null;
  const rows = await findMany<ChangelogDoc>("changelogs", filter, {
    sort: { recordedAt: -1, releasedAt: -1, createdAt: -1, _id: -1 },
  });
  try {
    const at = (row: typeof rows[number]) => temporalKey(row.recordedAt ?? row.releasedAt ?? row.createdAt);
    const entries = rows.sort((a,b) => at(b).localeCompare(at(a)) || b.id.localeCompare(a.id))
      .filter((row) => manage || row.status === "published" || (row.status === undefined && row.archivedAt === null))
      .map((row) => changelogDto(row as unknown as Record<string, unknown>));
    return json(req, { entries });
  } catch (error) {
    if (error instanceof ApiError && error.code === "bad_gateway") throw error;
    throw new ApiError("bad_gateway", "The changelog service returned an invalid entry list.");
  }
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:changelog");
  const body = await readJson<Record<string, unknown>>(req, DOCUMENT_BODY_LIMIT);
  if (body.status === "archived" || body.action === "archive") requireOwner(actor);
  assertOnlyFields(body);
  const fields = parseInput(body, true);
  const status = parseStatus(body.status, "draft");
  if (status === "published" || status === "archived") requirePermission(actor, "manage:changelog");
  const now = new Date();
  const row = await withTransaction(async session => {
    const created = await insertDoc<ChangelogDoc>("changelogs", {
    _id: newId("chg"),
    ...fields,
    title: fields.title!,
    description: fields.description!,
    // Keep the legacy search-index fields synchronized while new API clients
    // read the contract DTO above.
    body: fields.description!,
    entries: [],
    releasedAt: fields.recordedAt ?? null,
    ...(status === "published" ? { publishedAt: now } : {}),
    archivedAt: status === "archived" ? now : null,
    status,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
    }, session);
    await writeAudit({ req, actor, action: "changelogs.created", severity: "low", entityId: created.id, metadata: { status } }, session);
    return created;
  });
  return json(req, { entry: changelogDto(row as unknown as Record<string, unknown>) }, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:changelog");
  const body = await readJson<Record<string, unknown>>(req, DOCUMENT_BODY_LIMIT);
  if (body.status === "archived" || body.action === "archive") requireOwner(actor);
  const id = requiredString(body.id, "id", 160);
  const previous = await findById<ChangelogDoc>("changelogs", id);
  if (!previous || previous.deletedAt) throw new ApiError("not_found", "Changelog not found.");
  if (previous.archivedAt || previous.status === "archived" || (body.status === "draft" && previous.status !== "draft")) requireOwner(actor);
  const input = { ...body };
  delete input.id;
  assertOnlyFields(input);
  if (!Object.keys(input).length) throw new ApiError("bad_request", "Provide at least one changelog field to update.");
  if (body.precision !== undefined && body.precision !== previous.precision && body.recordedAt === undefined && previous.recordedAt) {
    throw new ApiError("bad_request", "Supply recordedAt when changing precision.");
  }
  const fields = parseInput({ ...input, precision: body.precision === undefined ? previous.precision : body.precision }, false);
  const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: actor.realAccount.id };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) patch[key] = value;
  }
  if (fields.description !== undefined) patch.body = fields.description;
  if (fields.recordedAt !== undefined) patch.releasedAt = fields.recordedAt;
  if (body.status !== undefined) {
    const status = parseStatus(body.status);
    patch.status = status;
    patch.archivedAt = status === "archived" ? (previous.archivedAt ?? new Date()) : null;
    if (status === "published" && !previous.publishedAt) patch.publishedAt = new Date();
  }
  const row = await withTransaction(async session => {
    const saved = await findOneAndUpdateGet<ChangelogDoc>("changelogs", { _id: id, updatedAt: previous.updatedAt, deletedAt: null }, patch, session);
    if (!saved) throw new ApiError("conflict", "Changelog changed. Refresh and retry.");
    await writeAudit({ req, actor, action: body.status === "archived" ? "changelogs.archived" : "changelogs.updated",
      severity: "moderate", entityId: id, metadata: { previous: previous.status, status: saved.status } }, session);
    return saved;
  });
  return json(req, { entry: changelogDto(row) });
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requireOwner(actor);
  requirePermission(actor, "delete:changelog");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  // Tombstones are retained for review; no route destroys either the entry or its audit trail.
  const previous = await findById<ChangelogDoc>("changelogs", id);
  if (!previous || previous.deletedAt) throw new ApiError("not_found", "Changelog not found.");
  const now = new Date();
  await withTransaction(async session => {
    const saved = await findOneAndUpdateGet<ChangelogDoc>("changelogs", { _id: id, deletedAt: null, updatedAt: previous.updatedAt }, {
      status: "archived", archivedAt: previous.archivedAt ?? now, deletedAt: now, updatedAt: now, updatedBy: actor.realAccount.id,
    }, session);
    if (!saved) throw new ApiError("conflict", "Changelog changed. Refresh and retry.");
    await writeAudit({ req, actor, action: "changelogs.deleted", severity: "high", entityId: id, metadata: { previous: previous.status } }, session);
  });
  return json(req, { ok: true });
});

function parseInput(body: Record<string, unknown>, create: boolean): Record<string, unknown> & {
  title?: string;
  category?: ChangelogCategory | null;
  description?: string;
  recordedAt?: Date | string | null;
  precision?: "time" | "date" | null;
  version?: string | null;
  build?: string | null;
  author?: string | null;
  source?: string | null;
  sections?: { category: ChangelogCategory; items: string[] }[];
} {
  const result: Record<string, unknown> = {};
  if (create || body.title !== undefined) result.title = requiredString(body.title, "title", 200);
  if (create || body.description !== undefined) {
    if (typeof body.description !== "string" || body.description.length > 20_000) {
      throw new ApiError("bad_request", "`description` must be a string of at most 20000 characters.");
    }
    result.description = body.description;
  }
  if (body.category !== undefined || create) result.category = parseCategory(body.category);
  if (body.recordedAt !== undefined || create) result.recordedAt = body.precision === "date" ? optionalDay(body.recordedAt, "recordedAt") : parseNullableDate(body.recordedAt, "recordedAt");
  if (body.precision !== undefined || create) result.precision = parsePrecision(body.precision);
  for (const field of ["version", "build", "author", "source"] as const) {
    if (body[field] !== undefined || create) result[field] = nullableString(body[field], field, 300);
  }
  if (body.sections !== undefined) result.sections = parseSections(body.sections);
  return result;
}

function parseCategory(value: unknown): ChangelogCategory | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !(CHANGELOG_CATEGORIES as readonly string[]).includes(value)) {
    throw new ApiError("bad_request", "`category` is not a supported changelog category.");
  }
  return value as ChangelogCategory;
}

function parseStatus(value: unknown, fallback?: ChangelogStatus): ChangelogStatus {
  if (value === undefined && fallback) return fallback;
  if (typeof value !== "string" || !(STATUSES as readonly string[]).includes(value)) {
    throw new ApiError("bad_request", "`status` must be draft, published, or archived.");
  }
  return value as ChangelogStatus;
}

function parsePrecision(value: unknown): "time" | "date" | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !(PRECISIONS as readonly string[]).includes(value)) {
    throw new ApiError("bad_request", "`precision` must be time, date, or null.");
  }
  return value as "time" | "date";
}

function parseNullableDate(value: unknown, field: string): Date | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new ApiError("bad_request", `\`${field}\` must be an ISO date string or null.`);
  const date = parseInstant(value);
  if (!date) throw new ApiError("bad_request", `\`${field}\` must be a valid date.`);
  return date;
}

function nullableString(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > max) {
    throw new ApiError("bad_request", `\`${field}\` must be a string or null (maximum ${max} characters).`);
  }
  return value;
}

function requiredString(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new ApiError("bad_request", `\`${field}\` must be a non-empty string of at most ${max} characters.`);
  }
  return value.trim();
}

function parseSections(value: unknown): { category: ChangelogCategory; items: string[] }[] {
  if (!Array.isArray(value) || value.length > 100) throw new ApiError("bad_request", "`sections` must be an array of at most 100 sections.");
  return value.map((section) => {
    if (typeof section !== "object" || section === null || Array.isArray(section)) {
      throw new ApiError("bad_request", "Each section must be an object.");
    }
    const item = section as Record<string, unknown>;
    const category = parseCategory(item.category);
    if (!category) throw new ApiError("bad_request", "Each section needs a supported category.");
    if (!Array.isArray(item.items) || item.items.length > 200 || item.items.some((text) => typeof text !== "string" || text.length > 5000)) {
      throw new ApiError("bad_request", "Each section needs an items array of strings (max 200 items, 5000 characters each).");
    }
    return { category, items: item.items as string[] };
  });
}

function assertOnlyFields(body: Record<string, unknown>): void {
  const unknown = Object.keys(body).find((key) => !INPUT_FIELDS.has(key));
  if (unknown) throw new ApiError("bad_request", `Unsupported changelog field: ${unknown}.`);
}

function hasManagePermission(actor: Awaited<ReturnType<typeof requireActor>>): boolean {
  return actor.permissions.has("manage:changelog") ||
    (actor.rank === "owner" && !actor.impersonating && !actor.invalidImpersonation);
}
