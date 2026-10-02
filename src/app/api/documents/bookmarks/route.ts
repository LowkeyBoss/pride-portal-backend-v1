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
import { ApiError, json, readJson, str } from "@/lib/http";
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
  }, { sort: { createdAt: -1, _id: -1 } });
  return json(req, { bookmarks: rows.map((row) => row.documentId) });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "view:documents");
  const body = await readJson<Record<string, unknown>>(req);
  const unknown = Object.keys(body).find((key) => key !== "documentId");
  if (unknown) throw new ApiError("bad_request", `Unsupported bookmark field: ${unknown}.`);
  const documentId = str(body, "documentId", { required: true, max: 160 })!;
  const existing = await findOne<DocumentBookmarkDoc>("documentBookmarks", {
    documentId,
    staffId: actor.account.id,
  });

  if (existing) {
    await deleteOneDoc<DocumentBookmarkDoc>("documentBookmarks", { _id: existing.id, staffId: actor.account.id });
  } else {
    const doc = await findById<DocumentDoc>("documents", documentId);
    if (!doc || !(await canViewDocument(actor, doc))) throw new ApiError("not_found", "Document not found.");
    try {
      await insertDoc<DocumentBookmarkDoc>("documentBookmarks", {
        _id: edgeId(documentId, actor.account.id),
        documentId,
        staffId: actor.account.id,
        createdAt: new Date(),
      });
    } catch (error) {
      if (!isDupKeyError(error)) throw error;
    }
  }

  const rows = await findMany<DocumentBookmarkDoc>("documentBookmarks", {
    staffId: actor.account.id,
  }, { sort: { createdAt: -1, _id: -1 } });
  return json(req, { bookmarks: rows.map((row) => row.documentId) });
});
