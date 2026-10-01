import {
  deleteOneDoc,
  findById,
  updateOneGet,
  upsertGet,
  type DocumentCollaboratorDoc,
  type DocumentDoc,
} from "@/db";
import { ApiError, enumValue, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertStaffExists, audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:document_collaborators");
  const body = await readJson(req);
  const documentId = str(body, "documentId", { required: true })!;
  const staffId = str(body, "staffId", { required: true })!;
  const role = enumValue(body, "role", ["editor", "viewer"] as const) ?? "editor";
  const doc = await findById<DocumentDoc>("documents", documentId);
  if (!doc || doc.archivedAt) throw new ApiError("not_found", "Document not found.");
  await assertStaffExists(staffId);
  const row = await upsertGet<DocumentCollaboratorDoc>(
    "documentCollaborators",
    { documentId, staffId },
    { role },
    {
      _id: `${documentId}::${staffId}`,
      documentId,
      staffId,
      createdAt: new Date(),
      createdBy: actor.realAccount.id,
    },
  );
  await audit({ req, actor, action: "documents.collaborator_added", severity: "moderate", entityId: documentId, metadata: { staffId, role } });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:document_collaborators");
  const body = await readJson(req);
  const documentId = str(body, "documentId", { required: true })!;
  const staffId = str(body, "staffId", { required: true })!;
  const role = enumValue(body, "role", ["editor", "viewer"] as const, true)!;
  const row = await updateOneGet<DocumentCollaboratorDoc>(
    "documentCollaborators",
    { documentId, staffId },
    { role },
  );
  if (!row) throw new ApiError("not_found", "Collaborator not found.");
  return json(req, row);
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:document_collaborators");
  const url = new URL(req.url);
  const documentId = url.searchParams.get("documentId");
  const staffId = url.searchParams.get("staffId");
  if (!documentId || !staffId) throw new ApiError("bad_request", "`documentId` and `staffId` are required.");
  await deleteOneDoc<DocumentCollaboratorDoc>("documentCollaborators", { documentId, staffId });
  await audit({ req, actor, action: "documents.collaborator_removed", severity: "moderate", entityId: documentId, metadata: { staffId } });
  return json(req, { ok: true });
});
