import {
  findMany,
  updateById,
  withTransaction,
  type DocumentCollaboratorDoc,
  type DocumentDoc,
  type PortalDocument,
} from "@/db";
import type { ClientSession, Filter } from "mongodb";
import { ApiError, enumValue, json, readJson } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";
import { portalDocumentDto } from "@/lib/document-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:document_order");
  const body = await readJson<Record<string, unknown>>(req);
  const unknown = Object.keys(body).find((key) => key !== "type" && key !== "order");
  if (unknown) throw new ApiError("bad_request", `Unsupported document-order field: ${unknown}.`);
  const type = enumValue(body, "type", ["handbook", "resource"] as const, true)!;
  const order = body.order;
  if (!Array.isArray(order) || order.length > 500 || order.some((id) => typeof id !== "string" || !id.trim())) {
    throw new ApiError("bad_request", "`order` must be an array of at most 500 document ids.");
  }
  const ids = order as string[];
  if (new Set(ids).size !== ids.length) throw new ApiError("bad_request", "`order` must not contain duplicate ids.");
  const docs = ids.length
    ? await findMany<DocumentDoc>("documents", { _id: { $in: ids } } as Filter<DocumentDoc>)
    : [];
  if (docs.length !== ids.length) throw new ApiError("bad_request", "Every ordered document must exist.");
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  for (const id of ids) {
    const doc = byId.get(id)!;
    const dto = portalDocumentDto(doc as unknown as Record<string, unknown>);
    if (dto.type !== type || doc.archivedAt) throw new ApiError("bad_request", "Every ordered document must be active and match the requested type.");
  }

  await withTransaction(async (session: ClientSession | undefined) => {
    for (let index = 0; index < ids.length; index++) {
      await updateById("documents", ids[index], {
        orderIndex: index,
        position: index,
        updatedAt: new Date(),
        updatedBy: actor.realAccount.id,
      }, session);
    }
  });
  const filter: Filter<DocumentDoc> = { archivedAt: null, $or: [{ type }, { type: { $exists: false } }] };
  const rows = await findMany<DocumentDoc>("documents", filter, { sort: { orderIndex: 1, title: 1, _id: 1 } });
  const documents = await Promise.all(rows.map(async (row) => {
    const collaborators = await findMany<DocumentCollaboratorDoc>("documentCollaborators", { documentId: row.id });
    return portalDocumentDto(row as unknown as Record<string, unknown>, collaborators as unknown as Record<string, unknown>[]);
  }));
  const orderedDocuments = documents.filter((document) => document.type === type);
  await audit({ req, actor, action: "documents.reordered", severity: "low", metadata: { type, count: ids.length } });
  return json(req, { documents: orderedDocuments });
});
