import { desc, eq, and } from "drizzle-orm";
import { db } from "@/db";
import { documentRevisions, documents } from "@/db/schema";
import { ApiError, intValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { canEditDocument, canViewDocument } from "@/lib/documents";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:document_revisions");
  const documentId = new URL(req.url).searchParams.get("documentId");
  if (!documentId) throw new ApiError("bad_request", "`documentId` is required.");
  const [doc] = await db.select().from(documents).where(eq(documents.id, documentId));
  if (!doc || !(await canViewDocument(actor, doc))) throw new ApiError("not_found", "Document not found.");
  const rows = await db
    .select()
    .from(documentRevisions)
    .where(eq(documentRevisions.documentId, documentId))
    .orderBy(desc(documentRevisions.version));
  return json(req, { items: rows, nextCursor: null });
});

/** Restore a previous revision as a new revision. */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "restore:document_revisions");
  const body = await readJson(req);
  const documentId = str(body, "documentId", { required: true })!;
  const version = intValue(body, "version");
  if (version === undefined) throw new ApiError("bad_request", "`version` is required.");

  const [doc] = await db.select().from(documents).where(eq(documents.id, documentId));
  if (!doc) throw new ApiError("not_found", "Document not found.");
  if (!(await canEditDocument(actor, doc))) throw new ApiError("forbidden", "You cannot edit this document.");

  const [target] = await db
    .select()
    .from(documentRevisions)
    .where(and(eq(documentRevisions.documentId, documentId), eq(documentRevisions.version, version)));
  if (!target) throw new ApiError("not_found", "Revision not found.");

  const nextVersion = doc.version + 1;
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(documents)
      .set({
        title: target.title,
        body: target.body,
        summary: target.summary,
        version: nextVersion,
        updatedAt: new Date(),
        updatedBy: actor.realAccount.id,
      })
      .where(eq(documents.id, documentId))
      .returning();
    await tx.insert(documentRevisions).values({
      id: newId("rev"),
      documentId,
      version: nextVersion,
      title: target.title,
      body: target.body,
      summary: target.summary,
      note: `Restored from v${version}`,
      createdBy: actor.realAccount.id,
    });
    return row;
  });

  await audit({ req, actor, action: "documents.revision_restored", severity: "high", entityId: documentId, metadata: { version } });
  return json(req, updated, 201);
});
