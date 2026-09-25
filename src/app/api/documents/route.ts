import {
  findById,
  findMany,
  findOne,
  findOneAndUpdateGet,
  insertDoc,
  updateById,
  withTransaction,
  type DocumentDoc,
  type DocumentRevisionDoc,
} from "@/db";
import type { ClientSession, Filter } from "mongodb";
import {
  ApiError,
  DOCUMENT_BODY_LIMIT,
  enumValue,
  intValue,
  json,
  newId,
  readJson,
  str,
} from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { canEditDocument } from "@/lib/documents";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:documents");
  const url = new URL(req.url);
  const slug = url.searchParams.get("slug");
  const category = url.searchParams.get("category");
  const includeBody = url.searchParams.get("includeBody") === "true" || Boolean(slug);
  const canSeeDrafts = actor.permissions.has("view:documents_drafts");

  const filter: Filter<DocumentDoc> = { archivedAt: null };
  if (slug) filter.$or = [{ slug }, { aliases: slug }];
  if (category) filter.category = category;
  if (!canSeeDrafts) {
    filter.$and = [{ $or: [{ status: "published" }, { authorId: actor.account.id }] }];
  }

  const rows = await findMany<DocumentDoc>("documents", filter, {
    sort: { orderIndex: 1, title: 1 },
  });

  const items = rows.map((r) => (includeBody ? r : { ...r, body: undefined }));
  if (slug) {
    if (!items.length) throw new ApiError("not_found", "Document not found.");
    return json(req, items[0]);
  }
  return json(req, { items, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:documents");
  const body = await readJson(req, DOCUMENT_BODY_LIMIT);
  const slug = str(body, "slug", { required: true, max: 120 })!.toLowerCase();
  const existing = await findOne<DocumentDoc>("documents", { slug });
  if (existing) throw new ApiError("conflict", "A document with that slug already exists.");

  const id = newId("doc");
  const now = new Date();
  const row = await insertDoc<DocumentDoc>("documents", {
    _id: id,
    slug,
    aliases: [],
    title: str(body, "title", { required: true, max: 200 })!,
    summary: str(body, "summary", { max: 500 }) ?? "",
    body: str(body, "body", { max: DOCUMENT_BODY_LIMIT }) ?? "",
    category: str(body, "category", { max: 60 }) ?? "handbook",
    status: "draft",
    version: 1,
    orderIndex: intValue(body, "orderIndex") ?? 0,
    authorId: actor.account.id,
    publishedAt: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });

  await insertDoc<DocumentRevisionDoc>("documentRevisions", {
    _id: newId("rev"),
    documentId: id,
    version: 1,
    title: row.title,
    body: row.body,
    summary: row.summary,
    note: "Initial revision",
    createdAt: now,
    createdBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "documents.created", severity: "moderate", entityId: id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const body = await readJson(req, DOCUMENT_BODY_LIMIT);
  const id = str(body, "id", { required: true })!;
  const expectedVersion = intValue(body, "expectedVersion");
  const status = enumValue(body, "status", ["draft", "published"] as const);

  const doc = await findById<DocumentDoc>("documents", id);
  if (!doc || doc.archivedAt) throw new ApiError("not_found", "Document not found.");
  if (!(await canEditDocument(actor, doc))) {
    throw new ApiError("forbidden", "You cannot edit this document.");
  }
  if (expectedVersion !== undefined && expectedVersion !== doc.version) {
    throw new ApiError("conflict", "This document was modified by someone else.");
  }
  if (status === "published") {
    // Only the author (or a document manager with publish rights) may publish.
    requirePermission(actor, "publish:documents");
    if (doc.authorId !== actor.account.id && !actor.permissions.has("manage:documents")) {
      throw new ApiError("forbidden", "Only the author may publish this document.");
    }
  }

  const title = str(body, "title", { max: 200 });
  const summary = str(body, "summary", { max: 500 });
  const text = str(body, "body", { max: DOCUMENT_BODY_LIMIT });
  const note = str(body, "note", { max: 200 }) ?? null;
  const nextVersion = doc.version + 1;

  // Optimistic concurrency, enforced ATOMICALLY: the expected version is part
  // of the update filter, so exactly one writer can move the document from
  // `doc.version` to `nextVersion` — even without multi-document transactions
  // (standalone servers) and regardless of when the pre-check above ran.
  const updated = await withTransaction(async (session: ClientSession | undefined) => {
    const row = await findOneAndUpdateGet<DocumentDoc>(
      "documents",
      { _id: id, version: doc.version },
      {
        ...(title ? { title } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(text !== undefined ? { body: text } : {}),
        ...(status ? { status, publishedAt: status === "published" ? new Date() : null } : {}),
        version: nextVersion,
        updatedAt: new Date(),
        updatedBy: actor.realAccount.id,
      },
      session,
    );
    if (!row) {
      // Someone else won the race between our read and this update.
      throw new ApiError("conflict", "This document was modified by someone else.");
    }
    await insertDoc<DocumentRevisionDoc>(
      "documentRevisions",
      {
        _id: newId("rev"),
        documentId: id,
        version: nextVersion,
        title: row.title,
        body: row.body,
        summary: row.summary,
        note,
        createdAt: new Date(),
        createdBy: actor.realAccount.id,
      },
      session,
    );
    return row;
  });

  await audit({ req, actor, action: "documents.updated", severity: "moderate", entityId: id, metadata: { status } });
  return json(req, updated);
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "delete:documents");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const row = await updateById("documents", id, {
    archivedAt: new Date(),
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "Document not found.");
  await audit({ req, actor, action: "documents.archived", severity: "high", entityId: id });
  return json(req, { ok: true });
});
