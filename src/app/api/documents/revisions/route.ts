import {
  findById,
  findMany,
  findOneAndUpdateGet,
  insertDoc,
  withTransaction,
  type DocumentCollaboratorDoc,
  type DocumentDoc,
  type DocumentRevisionDoc,
  type PortalDocument,
} from "@/db";
import type { ClientSession } from "mongodb";
import { ApiError, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { canEditDocument, canViewDocument } from "@/lib/documents";
import { audit } from "@/lib/services";
import { documentRevisionDto } from "@/lib/document-revision-dto";
import { portalDocumentDto } from "@/lib/document-dto";
import { lineDiff } from "@/lib/document-diff";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:document_revisions");
  const url = new URL(req.url);
  const documentId = url.searchParams.get("documentId");
  if (!documentId) throw new ApiError("bad_request", "`documentId` is required.");
  const doc = await findById<DocumentDoc>("documents", documentId);
  if (!doc || !(await canViewDocument(actor, doc))) throw new ApiError("not_found", "Document not found.");
  const rows = await findMany<DocumentRevisionDoc>("documentRevisions", { documentId }, { sort: { version: -1, _id: -1 } });
  const revisions = rows.map((row) => documentRevisionDto(row as unknown as Record<string, unknown>));
  const compareId = url.searchParams.get("compare");
  if (!compareId) return json(req, { revisions });
  const toId = url.searchParams.get("to");
  if (!toId) throw new ApiError("bad_request", "`to` is required when `compare` is supplied.");
  const from = rows.find((row) => row.id === compareId);
  if (!from) throw new ApiError("not_found", "Source revision not found.");
  const fromDto = documentRevisionDto(from as unknown as Record<string, unknown>);
  let toContent: string;
  let toSections: { id: string; heading: string; body: string }[];
  let diffTo: string;
  if (toId === "current") {
    toContent = doc.content ?? doc.body;
    toSections = doc.sections ?? [];
    diffTo = "current";
  } else {
    const target = rows.find((row) => row.id === toId);
    if (!target) throw new ApiError("not_found", "Target revision not found.");
    const targetDto = documentRevisionDto(target as unknown as Record<string, unknown>);
    toContent = targetDto.content;
    toSections = targetDto.sections;
    diffTo = targetDto.id;
  }
  const fromText = revisionText(fromDto.content, fromDto.sections);
  const toText = revisionText(toContent, toSections);
  const diff = lineDiff(fromText, toText);
  return json(req, {
    revisions,
    diff: {
      from: fromDto.id,
      to: diffTo,
      lines: diff.lines,
      stats: { added: diff.added, removed: diff.removed },
    },
  });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "restore:document_revisions");
  const body = await readJson<Record<string, unknown>>(req);
  const unknown = Object.keys(body).find((key) => key !== "documentId" && key !== "revisionId");
  if (unknown) throw new ApiError("bad_request", `Unsupported revision restore field: ${unknown}.`);
  const documentId = str(body, "documentId", { required: true, max: 160 })!;
  const revisionId = str(body, "revisionId", { required: true, max: 160 })!;
  const doc = await findById<DocumentDoc>("documents", documentId);
  if (!doc || doc.archivedAt) throw new ApiError("not_found", "Document not found.");
  if (!(await canEditDocument(actor, doc))) throw new ApiError("forbidden", "You cannot edit this document.");
  const target = await findById<DocumentRevisionDoc>("documentRevisions", revisionId);
  if (!target || target.documentId !== documentId) throw new ApiError("not_found", "Revision not found.");
  const targetDto = documentRevisionDto(target as unknown as Record<string, unknown>);
  const now = new Date();
  const nextVersion = doc.version + 1;
  const updated = await withTransaction(async (session: ClientSession | undefined) => {
    const row = await findOneAndUpdateGet<DocumentDoc>("documents", { _id: documentId, version: doc.version }, {
      title: targetDto.title,
      description: targetDto.description,
      summary: targetDto.description,
      content: targetDto.content,
      body: targetDto.content,
      sections: targetDto.sections,
      publishedContent: targetDto.content,
      publishedSections: targetDto.sections,
      status: "published",
      publishedAt: now,
      hasDraft: false,
      version: nextVersion,
      updatedAt: now,
      updatedBy: actor.realAccount.id,
    }, session);
    if (!row) return null;
    await insertDoc<DocumentRevisionDoc>("documentRevisions", {
      _id: newId("rev"),
      documentId,
      version: nextVersion,
      title: targetDto.title,
      description: targetDto.description,
      summary: targetDto.description,
      content: targetDto.content,
      body: targetDto.content,
      sections: targetDto.sections,
      changeSummary: `Restored from v${targetDto.version}`,
      note: `Restored from v${targetDto.version}`,
      changedBy: actor.realAccount.id,
      changedByName: null,
      kind: "restored",
      restoredFromVersion: targetDto.version,
      createdAt: now,
      createdBy: actor.realAccount.id,
    }, session);
    return row;
  });
  if (!updated) throw new ApiError("conflict", "This document was modified by someone else.");
  await audit({ req, actor, action: "documents.revision_restored", severity: "high", entityId: documentId, metadata: { revisionId, version: targetDto.version } });
  return json(req, { document: await loadDocument(updated) });
});

async function loadDocument(row: PortalDocument) {
  const collaborators = await findMany<DocumentCollaboratorDoc>("documentCollaborators", { documentId: row.id });
  return portalDocumentDto(row as unknown as Record<string, unknown>, collaborators as unknown as Record<string, unknown>[]);
}

function revisionText(content: string, sections: { id: string; heading: string; body: string }[]): string {
  if (content) return content;
  return sections.map((section) => `${section.heading}\n${section.body}`).join("\n\n");
}
