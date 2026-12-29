import {
  findById,
  findMany,
  findOne,
  findOneAndUpdateGet,
  insertDoc,
  updateById,
  withTransaction,
  type DocumentCollaboratorDoc,
  type DocumentDoc,
  type DocumentRevisionDoc,
  type PortalDocument,
} from "@/db";
import type { ClientSession, Filter } from "mongodb";
import { ApiError, DOCUMENT_BODY_LIMIT, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { canEditDocument, canViewDocument } from "@/lib/documents";
import { audit } from "@/lib/services";
import { portalDocumentDto, type PortalDocumentDto } from "@/lib/document-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TYPES = ["handbook", "resource"] as const;
const RESOURCE_CATEGORIES = ["handbook", "templates", "guides", "policies"] as const;
const CREATE_FIELDS = new Set(["type", "title", "description", "slug", "category", "tags", "content", "sections"]);
const SAVE_FIELDS = new Set([
  "id", "action", "title", "description", "slug", "category", "tags", "content", "sections",
  "baseDocumentUpdatedAt", "collaboratorDraftUpdatedAt",
]);

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:documents");
  const url = new URL(req.url);
  const type = url.searchParams.get("type");
  if (type !== null && !(TYPES as readonly string[]).includes(type)) {
    throw new ApiError("bad_request", "`type` must be handbook or resource.");
  }
  const scope = url.searchParams.get("scope");
  if (scope !== null && scope !== "manage") throw new ApiError("bad_request", "`scope` must be manage when provided.");
  const manage = scope === "manage";
  if (manage) requirePermission(actor, "manage:documents");
  const slug = url.searchParams.get("slug");

  const filter: Filter<DocumentDoc> = {};
  if (slug) filter.$or = [{ slug }, { aliases: slug }];
  if (!manage) {
    filter.archivedAt = null;
    if (!actor.permissions.has("view:documents_drafts")) {
      const collaborations = await findMany<DocumentCollaboratorDoc>("documentCollaborators", {
        staffId: actor.account.id,
        role: "editor",
        status: { $nin: ["pending", "dismissed"] },
      });
      const visibleIds = collaborations.map((item) => item.documentId);
      filter.$and = [{ $or: [{ status: "published" }, { authorId: actor.account.id }, { _id: { $in: visibleIds } }] }];
    }
  }
  const rows = await findMany<DocumentDoc>("documents", filter, { sort: { orderIndex: 1, title: 1, _id: 1 } });
  let filtered: PortalDocument[];
  if (manage) {
    filtered = rows;
  } else {
    const visibility = await Promise.all(rows.map(async (row) => ({ row, canView: await canViewDocument(actor, row) })));
    filtered = visibility.filter((item) => item.canView).map((item) => item.row);
  }
  const documents = await Promise.all(filtered.map((row) => loadPortalDocument(row)));
  const byType = type ? documents.filter((document) => document.type === type) : documents;

  if (slug) {
    return json(req, { document: byType[0] ?? null });
  }
  return json(req, { documents: byType });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:documents");
  const body = await readJson<Record<string, unknown>>(req, DOCUMENT_BODY_LIMIT);
  assertOnlyFields(body, CREATE_FIELDS);
  const type = enumValue(body, "type", TYPES, true)!;
  const title = requiredText(body.title, "title", 200);
  const description = optionalText(body, "description", 5000) ?? "";
  const slug = (optionalText(body, "slug", 120) ?? slugify(title)).toLowerCase();
  if (!slug) throw new ApiError("bad_request", "`slug` cannot be empty.");
  if (await findOne<DocumentDoc>("documents", { slug })) throw new ApiError("conflict", "A document with that slug already exists.");
  const category = body.category === undefined
    ? (type === "handbook" ? "handbook" : null)
    : nullableText(body, "category", 80) ?? null;
  validateDocumentCategory(type, category);
  const tags = parseTags(body.tags);
  const content = optionalText(body, "content", DOCUMENT_BODY_LIMIT) ?? "";
  const sections = parseSectionInput(body.sections, false);
  const id = newId("doc");
  const now = new Date();
  const row = await insertDoc<DocumentDoc>("documents", {
    _id: id,
    slug,
    aliases: [],
    type,
    title,
    summary: description,
    description,
    body: content,
    content,
    sections,
    publishedContent: null,
    publishedSections: null,
    category,
    tags,
    status: "draft",
    hidden: false,
    version: 1,
    orderIndex: 0,
    position: 0,
    hasDraft: true,
    authorId: actor.account.id,
    publishedAt: null,
    lastReviewedAt: null,
    collaboratorDrafts: [],
    relations: [],
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "documents.created", severity: "moderate", entityId: id });
  return json(req, { document: await loadPortalDocument(row) }, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const body = await readJson<Record<string, unknown>>(req, DOCUMENT_BODY_LIMIT);
  const id = str(body, "id", { required: true, max: 160 })!;
  const action = str(body, "action", { required: true, max: 20 });
  const doc = await findById<DocumentDoc>("documents", id);
  if (!doc || doc.archivedAt) throw new ApiError("not_found", "Document not found.");
  if (!(await canEditDocument(actor, doc))) throw new ApiError("forbidden", "You cannot edit this document.");

  if (action === "save") {
    assertOnlyFields(body, SAVE_FIELDS);
    const updated = await saveDocument(actor, id, doc, body);
    await audit({ req, actor, action: "documents.saved", severity: "moderate", entityId: id });
    return json(req, { document: await loadPortalDocument(updated) });
  }

  const allowed = action === "publish" ? ["id", "action", "changeSummary"] : ["id", "action"];
  assertOnlyFields(body, new Set(allowed));
  const now = new Date();
  const patch: Record<string, unknown> = { updatedAt: now, updatedBy: actor.realAccount.id, version: doc.version + 1 };
  let revision: DocumentRevisionDoc | null = null;

  if (action === "publish") {
    requirePermission(actor, "publish:documents");
    const content = doc.content !== undefined ? doc.content : doc.body;
    const sections = doc.sections ?? [];
    patch.status = "published";
    patch.publishedAt = now;
    patch.publishedContent = content;
    patch.publishedSections = sections;
    patch.hasDraft = false;
    patch.hidden = false;
    revision = makeRevision(id, doc.version + 1, doc.title, doc.description ?? doc.summary, content, sections,
      optionalText(body, "changeSummary", 500) ?? null, actor.realAccount.id, now, "published", null);
  } else if (action === "hide" || action === "show") {
    patch.hidden = action === "hide";
  } else if (action === "archive") {
    requirePermission(actor, "manage:documents");
    patch.archivedAt = now;
  } else if (action === "unarchive") {
    requirePermission(actor, "manage:documents");
    patch.archivedAt = null;
  } else {
    throw new ApiError("bad_request", "Unsupported document action.");
  }

  const updated = await withTransaction(async (session: ClientSession | undefined) => {
    const row = await findOneAndUpdateGet<DocumentDoc>("documents", { _id: id, version: doc.version }, patch, session);
    if (!row) return null;
    if (revision) await insertDoc<DocumentRevisionDoc>("documentRevisions", revision, session);
    return row;
  });
  if (!updated) throw new ApiError("conflict", "This document was modified by someone else.");
  await audit({ req, actor, action: `documents.${action}`, severity: "moderate", entityId: id });
  return json(req, { document: await loadPortalDocument(updated) });
});

/** Legacy backend-only hard delete route; the frontendcontract has no caller. */
export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "delete:documents");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const row = await updateById("documents", id, { archivedAt: new Date(), updatedBy: actor.realAccount.id });
  if (!row) throw new ApiError("not_found", "Document not found.");
  await audit({ req, actor, action: "documents.archived", severity: "high", entityId: id });
  return json(req, { ok: true });
});

async function loadPortalDocument(row: PortalDocument | PortalDocumentDto): Promise<PortalDocumentDto> {
  const id = row.id;
  const collaborators = await findMany<DocumentCollaboratorDoc>("documentCollaborators", { documentId: id }, { sort: { createdAt: 1, _id: 1 } });
  return portalDocumentDto(row as unknown as Record<string, unknown>, collaborators as unknown as Record<string, unknown>[]);
}

async function saveDocument(actor: Awaited<ReturnType<typeof requireActor>>, id: string, doc: PortalDocument, body: Record<string, unknown>) {
  if (body.baseDocumentUpdatedAt !== undefined && !sameTimestamp(body.baseDocumentUpdatedAt, doc.updatedAt)) {
    throw new ApiError("conflict", "This document was modified by someone else.");
  }
  const fields: Record<string, unknown> = {};
  const title = optionalText(body, "title", 200);
  if (title !== undefined) {
    if (!title) throw new ApiError("bad_request", "`title` must not be empty.");
    fields.title = title;
  }
  const description = optionalText(body, "description", 5000);
  if (description !== undefined) fields.description = description;
  const slug = optionalText(body, "slug", 120);
  if (slug !== undefined) {
    if (!slug) throw new ApiError("bad_request", "`slug` must not be empty.");
    const normalized = slug.toLowerCase();
    const existing = await findOne<DocumentDoc>("documents", { slug: normalized });
    if (existing && existing.id !== id) throw new ApiError("conflict", "A document with that slug already exists.");
    fields.slug = normalized;
  }
  if (body.category !== undefined) {
    const category = nullableText(body, "category", 80) ?? null;
    validateDocumentCategory(doc.type ?? legacyType(doc.category), category);
    fields.category = category;
  }
  if (body.tags !== undefined) fields.tags = parseTags(body.tags);
  if (body.content !== undefined) fields.content = optionalText(body, "content", DOCUMENT_BODY_LIMIT)!;
  if (body.sections !== undefined) fields.sections = parseSectionInput(body.sections, true);
  if (!Object.keys(fields).length) throw new ApiError("bad_request", "Provide at least one document field to save.");

  const isCollaborator = doc.authorId !== actor.account.id && !actor.permissions.has("manage:documents");
  const now = new Date();
  if (isCollaborator) {
    const currentDrafts = doc.collaboratorDrafts ?? [];
    const prior = currentDrafts.find((draft) => draft.staffId === actor.account.id);
    if (body.collaboratorDraftUpdatedAt !== undefined && (!prior || !sameTimestamp(body.collaboratorDraftUpdatedAt, prior.updatedAt))) {
      throw new ApiError("conflict", "A collaborator draft changed while this document was being edited.");
    }
    const draft = {
      id: prior?.id ?? newId("docdraft"),
      staffId: actor.account.id,
      payload: fields,
      baseDocumentUpdatedAt: doc.updatedAt,
      createdAt: prior?.createdAt ?? now,
      updatedAt: now,
      conflicted: false,
    };
    const nextDrafts = [...currentDrafts.filter((item) => item.staffId !== actor.account.id), draft];
    const updated = await atomicUpdate(id, doc.version, { collaboratorDrafts: nextDrafts, updatedAt: doc.updatedAt, version: doc.version + 1 });
    if (!updated) throw new ApiError("conflict", "This document was modified by someone else.");
    return updated;
  }

  if (body.collaboratorDraftUpdatedAt !== undefined) {
    const latest = latestCollaboratorDraftAt(doc.collaboratorDrafts ?? []);
    if (!latest || !sameTimestamp(body.collaboratorDraftUpdatedAt, latest)) {
      throw new ApiError("conflict", "A collaborator draft changed while this document was being edited.");
    }
  }
  const patch: Record<string, unknown> = { updatedAt: now, updatedBy: actor.realAccount.id, version: doc.version + 1 };
  if (fields.title !== undefined) patch.title = fields.title;
  if (fields.description !== undefined) {
    patch.description = fields.description;
    patch.summary = fields.description;
  }
  if (fields.slug !== undefined) patch.slug = fields.slug;
  if (fields.category !== undefined) patch.category = fields.category;
  if (fields.tags !== undefined) patch.tags = fields.tags;
  if (fields.content !== undefined) {
    patch.content = fields.content;
    patch.body = fields.content;
  }
  if (fields.sections !== undefined) patch.sections = fields.sections;
  // The published snapshot stores content and sections, but not all metadata
  // fields; any explicit save therefore represents a draft until published.
  patch.hasDraft = true;
  const updated = await atomicUpdate(id, doc.version, patch);
  if (!updated) throw new ApiError("conflict", "This document was modified by someone else.");
  return updated;
}

async function atomicUpdate(id: string, version: number, patch: Record<string, unknown>) {
  return withTransaction(async (session: ClientSession | undefined) => {
    return findOneAndUpdateGet<DocumentDoc>("documents", { _id: id, version }, patch, session);
  });
}

function makeRevision(
  documentId: string,
  version: number,
  title: string,
  description: string,
  content: string,
  sections: { id: string; heading: string; body: string }[],
  changeSummary: string | null,
  actorId: string,
  createdAt: Date,
  kind: "published" | "restored",
  restoredFromVersion: number | null,
): DocumentRevisionDoc {
  return {
    _id: newId("rev"),
    documentId,
    version,
    title,
    description,
    summary: description,
    content,
    body: content,
    sections,
    changeSummary,
    note: changeSummary,
    changedBy: actorId,
    changedByName: null,
    createdBy: actorId,
    kind,
    restoredFromVersion,
    createdAt,
  } as DocumentRevisionDoc;
}

function parseTags(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100 || value.some((tag) => typeof tag !== "string" || tag.length > 80)) {
    throw new ApiError("bad_request", "`tags` must be an array of at most 100 strings.");
  }
  return value.map((tag) => (tag as string).trim());
}

function parseSectionInput(value: unknown, preserveIds: boolean): { id: string; heading: string; body: string }[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200) throw new ApiError("bad_request", "`sections` must be an array of at most 200 sections.");
  return value.map((section) => {
    if (typeof section !== "object" || section === null || Array.isArray(section)) throw new ApiError("bad_request", "Each section must be an object.");
    const item = section as Record<string, unknown>;
    const heading = optionalText(item, "heading", 200);
    const body = optionalText(item, "body", 20_000);
    if (heading === undefined || body === undefined) throw new ApiError("bad_request", "Each section needs `heading` and `body`.");
    const id = item.id === undefined ? newId("sec") : requiredText(item.id, "id", 160);
    if (preserveIds && !id) throw new ApiError("bad_request", "Section id is required.");
    return { id, heading, body };
  });
}

function validateDocumentCategory(type: "handbook" | "resource", category: string | null): void {
  if (type === "resource" && (category === null || !(RESOURCE_CATEGORIES as readonly string[]).includes(category))) {
    throw new ApiError("bad_request", "Resource category must be handbook, templates, guides, or policies.");
  }
}

function legacyType(category: string | null): "handbook" | "resource" {
  return category === "templates" || category === "guides" || category === "policies" ? "resource" : "handbook";
}

function requiredText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new ApiError("bad_request", `\`${field}\` must be a non-empty string of at most ${max} characters.`);
  }
  return value.trim();
}

function optionalText(body: Record<string, unknown>, field: string, max: number): string | undefined {
  if (body[field] === undefined) return undefined;
  if (typeof body[field] !== "string" || (body[field] as string).length > max) {
    throw new ApiError("bad_request", `\`${field}\` must be a string of at most ${max} characters.`);
  }
  return (body[field] as string).trim();
}

function nullableText(body: Record<string, unknown>, field: string, max: number): string | null | undefined {
  if (body[field] === undefined) return undefined;
  if (body[field] === null) return null;
  return optionalText(body, field, max) ?? null;
}

function assertOnlyFields(body: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  const unknown = Object.keys(body).find((key) => !allowed.has(key));
  if (unknown) throw new ApiError("bad_request", `Unsupported document field: ${unknown}.`);
}

function slugify(title: string): string {
  return title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 120);
}

function sameTimestamp(value: unknown, expected: Date | string): boolean {
  if (typeof value !== "string") return false;
  const actualDate = new Date(value);
  const expectedDate = expected instanceof Date ? expected : new Date(expected);
  return Number.isFinite(actualDate.getTime()) && Number.isFinite(expectedDate.getTime()) && actualDate.getTime() === expectedDate.getTime();
}

function latestCollaboratorDraftAt(drafts: NonNullable<DocumentDoc["collaboratorDrafts"]>): Date | string | null {
  if (!drafts.length) return null;
  return drafts.reduce<Date | string>((latest, item) => {
    const at = new Date(item.updatedAt).getTime();
    const latestAt = new Date(latest).getTime();
    return at > latestAt ? item.updatedAt : latest;
  }, drafts[0].updatedAt);
}
