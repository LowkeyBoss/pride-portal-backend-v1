import {
  deleteOneDoc,
  findById,
  findMany,
  findOne,
  findOneAndUpdateGet,
  insertDoc,
  updateOneGet,
  upsertGet,
  withTransaction,
  type DocumentCollaboratorDoc,
  type DocumentDoc,
} from "@/db";
import type { ClientSession } from "mongodb";
import { ApiError, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertStaffExists, audit } from "@/lib/services";
import { portalDocumentDto } from "@/lib/document-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:document_collaborators");
  const body = await readJson<Record<string, unknown>>(req);
  assertOnlyFields(body, ["documentId", "staffId"]);
  const documentId = str(body, "documentId", { required: true, max: 160 })!;
  const staffId = str(body, "staffId", { required: true, max: 160 })!;
  const doc = await findById<DocumentDoc>("documents", documentId);
  if (!doc || doc.archivedAt) throw new ApiError("not_found", "Document not found.");
  await assertStaffExists(staffId);
  await upsertGet<DocumentCollaboratorDoc>(
    "documentCollaborators",
    { documentId, staffId },
    { role: "editor", status: "accepted", acknowledgedAt: null },
    {
      _id: `${documentId}::${staffId}`,
      documentId,
      staffId,
      role: "editor",
      status: "accepted",
      acknowledgedAt: null,
      createdAt: new Date(),
      createdBy: actor.realAccount.id,
    },
  );
  await audit({ req, actor, action: "documents.collaborator_added", severity: "moderate", entityId: documentId, metadata: { staffId } });
  return json(req, { document: await loadDocument(documentId) });
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const body = await readJson<Record<string, unknown>>(req);
  const action = str(body, "action", { required: true, max: 20 });
  const documentId = str(body, "documentId", { required: true, max: 160 })!;
  const doc = await findById<DocumentDoc>("documents", documentId);
  if (!doc || doc.archivedAt) throw new ApiError("not_found", "Document not found.");

  if (action === "acknowledge") {
    assertOnlyFields(body, ["action", "documentId"]);
    const row = await updateOneGet<DocumentCollaboratorDoc>(
      "documentCollaborators",
      { documentId, staffId: actor.account.id, status: { $ne: "dismissed" } },
      { acknowledgedAt: new Date() },
    );
    if (!row) throw new ApiError("not_found", "Document collaboration not found.");
    await audit({ req, actor, action: "documents.collaboration_acknowledged", severity: "low", entityId: documentId });
    return json(req, { document: await loadDocument(documentId) });
  }

  if (action !== "accept" && action !== "dismiss") throw new ApiError("bad_request", "`action` must be acknowledge, accept, or dismiss.");
  assertOnlyFields(body, ["action", "documentId", "staffId"]);
  const staffId = str(body, "staffId", { required: true, max: 160 })!;
  if (actor.account.id !== doc.authorId && !actor.permissions.has("manage:documents")) {
    requirePermission(actor, "manage:document_collaborators");
  }
  const drafts = doc.collaboratorDrafts ?? [];
  const draft = drafts.find((item) => item.staffId === staffId);
  if (!draft) throw new ApiError("not_found", "Collaborator draft not found.");

  const now = new Date();
  if (action === "dismiss") {
    const updated = await findOneAndUpdateGet<DocumentDoc>("documents", { _id: documentId, version: doc.version }, {
      collaboratorDrafts: drafts.filter((item) => item.staffId !== staffId),
      updatedAt: doc.updatedAt,
      version: doc.version + 1,
    });
    if (!updated) throw new ApiError("conflict", "The document changed while the collaborator draft was being dismissed.");
    await audit({ req, actor, action: "documents.collaboration_dismissed", severity: "moderate", entityId: documentId, metadata: { staffId } });
    return json(req, { document: await loadDocument(documentId) });
  }

  if (!sameTimestamp(draft.baseDocumentUpdatedAt, doc.updatedAt)) {
    const conflictedDrafts = drafts.map((item) => item.staffId === staffId ? { ...item, conflicted: true, updatedAt: now } : item);
    await findOneAndUpdateGet<DocumentDoc>("documents", { _id: documentId, version: doc.version }, {
      collaboratorDrafts: conflictedDrafts,
      updatedAt: doc.updatedAt,
      version: doc.version + 1,
    });
    throw new ApiError("conflict", "The document changed after this collaborator draft was created.");
  }

  const patch = validateDraftPayload(draft.payload);
  if (typeof patch.slug === "string") {
    const existing = await findOne<DocumentDoc>("documents", { slug: patch.slug });
    if (existing && existing.id !== documentId) throw new ApiError("conflict", "A document with that slug already exists.");
  }
  const update: Record<string, unknown> = {
    ...patch,
    ...(patch.description !== undefined ? { summary: patch.description } : {}),
    ...(patch.content !== undefined ? { body: patch.content } : {}),
    collaboratorDrafts: drafts.filter((item) => item.staffId !== staffId),
    hasDraft: true,
    version: doc.version + 1,
    updatedAt: now,
    updatedBy: actor.realAccount.id,
  };
  const updated = await findOneAndUpdateGet<DocumentDoc>("documents", { _id: documentId, version: doc.version }, update);
  if (!updated) throw new ApiError("conflict", "The document changed while the collaborator draft was being accepted.");
  await audit({ req, actor, action: "documents.collaboration_accepted", severity: "moderate", entityId: documentId, metadata: { staffId } });
  return json(req, { document: await loadDocument(documentId) });
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:document_collaborators");
  const body = await readJson<Record<string, unknown>>(req);
  assertOnlyFields(body, ["documentId", "staffId"]);
  const documentId = str(body, "documentId", { required: true, max: 160 })!;
  const staffId = str(body, "staffId", { required: true, max: 160 })!;
  const doc = await findById<DocumentDoc>("documents", documentId);
  if (!doc) throw new ApiError("not_found", "Document not found.");
  const removed = await withTransaction(async (session: ClientSession | undefined) => {
    const count = await deleteOneDoc<DocumentCollaboratorDoc>("documentCollaborators", { documentId, staffId }, session);
    if (!count) return false;
    if (doc.collaboratorDrafts?.some((draft) => draft.staffId === staffId)) {
      const updated = await findOneAndUpdateGet<DocumentDoc>("documents", { _id: documentId, version: doc.version }, {
        collaboratorDrafts: doc.collaboratorDrafts.filter((draft) => draft.staffId !== staffId),
        updatedAt: doc.updatedAt,
        version: doc.version + 1,
      }, session);
      if (!updated) throw new ApiError("conflict", "The document changed while the collaborator was being removed.");
    }
    return true;
  });
  if (!removed) throw new ApiError("not_found", "Collaborator not found.");
  await audit({ req, actor, action: "documents.collaborator_removed", severity: "moderate", entityId: documentId, metadata: { staffId } });
  return json(req, { document: await loadDocument(documentId) });
});

async function loadDocument(id: string) {
  const document = await findById<DocumentDoc>("documents", id);
  if (!document) throw new ApiError("not_found", "Document not found.");
  const collaborators = await findMany<DocumentCollaboratorDoc>("documentCollaborators", { documentId: id }, { sort: { createdAt: 1, _id: 1 } });
  return portalDocumentDto(document as unknown as Record<string, unknown>, collaborators as unknown as Record<string, unknown>[]);
}

function assertOnlyFields(body: Record<string, unknown>, allowed: readonly string[]): void {
  const set = new Set(allowed);
  const unknown = Object.keys(body).find((key) => !set.has(key));
  if (unknown) throw new ApiError("bad_request", `Unsupported collaborator field: ${unknown}.`);
}

function sameTimestamp(left: Date | string, right: Date | string): boolean {
  const a = left instanceof Date ? left.getTime() : new Date(left).getTime();
  const b = right instanceof Date ? right.getTime() : new Date(right).getTime();
  return Number.isFinite(a) && Number.isFinite(b) && a === b;
}

function validateDraftPayload(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError("bad_gateway", "A collaborator draft is invalid.");
  }
  const payload = value as Record<string, unknown>;
  const allowed = new Set(["title", "description", "slug", "category", "tags", "content", "sections"]);
  const unknown = Object.keys(payload).find((key) => !allowed.has(key));
  if (unknown) throw new ApiError("bad_gateway", "A collaborator draft contains unsupported fields.");
  const output: Record<string, unknown> = {};
  for (const key of ["title", "description", "slug", "content"] as const) {
    const item = payload[key];
    if (item !== undefined) {
      if (typeof item !== "string") throw new ApiError("bad_gateway", "A collaborator draft is invalid.");
      output[key] = item;
    }
  }
  if (payload.category !== undefined) {
    if (payload.category !== null && typeof payload.category !== "string") throw new ApiError("bad_gateway", "A collaborator draft is invalid.");
    output.category = payload.category;
  }
  if (payload.tags !== undefined) {
    if (!Array.isArray(payload.tags) || payload.tags.some((tag) => typeof tag !== "string")) throw new ApiError("bad_gateway", "A collaborator draft is invalid.");
    output.tags = payload.tags;
  }
  if (payload.sections !== undefined) {
    if (!Array.isArray(payload.sections)) throw new ApiError("bad_gateway", "A collaborator draft is invalid.");
    output.sections = payload.sections;
  }
  return output;
}
