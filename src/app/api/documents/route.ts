import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { documentRevisions, documents } from "@/db/schema";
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

  const rows = await db
    .select()
    .from(documents)
    .where(
      and(
        isNull(documents.archivedAt),
        slug
          ? or(eq(documents.slug, slug), sql`${documents.aliases} ? ${slug}`)
          : sql`true`,
        category ? eq(documents.category, category) : sql`true`,
        canSeeDrafts
          ? sql`true`
          : or(eq(documents.status, "published"), eq(documents.authorId, actor.account.id)),
      ),
    )
    .orderBy(asc(documents.orderIndex), asc(documents.title));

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
  const [existing] = await db.select().from(documents).where(eq(documents.slug, slug));
  if (existing) throw new ApiError("conflict", "A document with that slug already exists.");

  const id = newId("doc");
  const [row] = await db
    .insert(documents)
    .values({
      id,
      slug,
      title: str(body, "title", { required: true, max: 200 })!,
      summary: str(body, "summary", { max: 500 }) ?? "",
      body: str(body, "body", { max: DOCUMENT_BODY_LIMIT }) ?? "",
      category: str(body, "category", { max: 60 }) ?? "handbook",
      status: "draft",
      authorId: actor.account.id,
      orderIndex: intValue(body, "orderIndex") ?? 0,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();

  await db.insert(documentRevisions).values({
    id: newId("rev"),
    documentId: id,
    version: 1,
    title: row.title,
    body: row.body,
    summary: row.summary,
    note: "Initial revision",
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

  const [doc] = await db.select().from(documents).where(eq(documents.id, id));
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
  const nextVersion = doc.version + 1;

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(documents)
      .set({
        ...(title ? { title } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(text !== undefined ? { body: text } : {}),
        ...(status ? { status, publishedAt: status === "published" ? new Date() : null } : {}),
        version: nextVersion,
        updatedAt: new Date(),
        updatedBy: actor.realAccount.id,
      })
      .where(eq(documents.id, id))
      .returning();
    await tx.insert(documentRevisions).values({
      id: newId("rev"),
      documentId: id,
      version: nextVersion,
      title: row.title,
      body: row.body,
      summary: row.summary,
      note: str(body, "note", { max: 200 }) ?? null,
      createdBy: actor.realAccount.id,
    });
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
  const [row] = await db
    .update(documents)
    .set({ archivedAt: new Date(), updatedBy: actor.realAccount.id })
    .where(eq(documents.id, id))
    .returning();
  if (!row) throw new ApiError("not_found", "Document not found.");
  await audit({ req, actor, action: "documents.archived", severity: "high", entityId: id });
  return json(req, { ok: true });
});
