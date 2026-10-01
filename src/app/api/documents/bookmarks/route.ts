import {
  deleteOneDoc,
  edgeId,
  findById,
  findMany,
  findOne,
  insertDoc,
  isDupKeyError,
  type DocumentBookmarkDoc,
  type DocumentDoc,
} from "@/db";
import { ApiError, boolValue, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { canViewDocument } from "@/lib/documents";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:documents");
  const rows = await findMany<DocumentBookmarkDoc>("documentBookmarks", {
    staffId: actor.account.id,
  });
  return json(req, { items: rows, nextCursor: null });
});

/** Toggle (or explicitly set) a bookmark for the current user. */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "view:documents");
  const body = await readJson(req);
  const documentId = str(body, "documentId", { required: true })!;
  const bookmarked = boolValue(body, "bookmarked");

  const existing = await findOne<DocumentBookmarkDoc>("documentBookmarks", {
    documentId,
    staffId: actor.account.id,
  });
  const shouldExist = bookmarked ?? !existing;

  if (shouldExist && !existing) {
    // Only a real document the caller may see can be bookmarked — otherwise a
    // bogus id would create an orphaned row (and probe draft document ids).
    const doc = await findById<DocumentDoc>("documents", documentId);
    if (!doc || !(await canViewDocument(actor, doc))) {
      throw new ApiError("not_found", "Document not found.");
    }
    try {
      await insertDoc<DocumentBookmarkDoc>("documentBookmarks", {
        _id: edgeId(documentId, actor.account.id),
        documentId,
        staffId: actor.account.id,
        createdAt: new Date(),
      });
    } catch (err) {
      if (!isDupKeyError(err)) throw err; // concurrent toggle — already exists
    }
  } else if (!shouldExist && existing) {
    await deleteOneDoc<DocumentBookmarkDoc>("documentBookmarks", {
      documentId,
      staffId: actor.account.id,
    });
  }
  return json(req, { documentId, bookmarked: shouldExist });
});
