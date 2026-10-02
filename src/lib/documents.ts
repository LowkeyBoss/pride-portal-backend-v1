import { findOne, type DocumentCollaboratorDoc, type PortalDocument } from "@/db";
import type { Actor } from "@/lib/auth";

export async function canEditDocument(actor: Actor, doc: PortalDocument): Promise<boolean> {
  if (actor.permissions.has("manage:documents")) return true;
  if (doc.authorId === actor.account.id) return true;
  const collab = await findOne<DocumentCollaboratorDoc>("documentCollaborators", {
    documentId: doc.id,
    staffId: actor.account.id,
    role: "editor",
  });
  return Boolean(collab && collab.status !== "pending" && collab.status !== "dismissed");
}

export async function canViewDocument(actor: Actor, doc: PortalDocument): Promise<boolean> {
  if (doc.archivedAt) return false;
  if (doc.hidden && !actor.permissions.has("manage:documents")) return canEditDocument(actor, doc);
  if (doc.status === "published") return actor.permissions.has("view:documents");
  if (actor.permissions.has("view:documents_drafts")) return true;
  return canEditDocument(actor, doc);
}
