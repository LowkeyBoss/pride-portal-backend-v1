import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { documentCollaborators, documents } from "@/db/schema";
import type { Actor } from "@/lib/auth";

export async function canEditDocument(
  actor: Actor,
  doc: typeof documents.$inferSelect,
): Promise<boolean> {
  if (actor.permissions.has("manage:documents")) return true;
  if (doc.authorId === actor.account.id) return true;
  const [collab] = await db
    .select()
    .from(documentCollaborators)
    .where(
      and(
        eq(documentCollaborators.documentId, doc.id),
        eq(documentCollaborators.staffId, actor.account.id),
        eq(documentCollaborators.role, "editor"),
      ),
    );
  return Boolean(collab);
}

export async function canViewDocument(
  actor: Actor,
  doc: typeof documents.$inferSelect,
): Promise<boolean> {
  if (doc.archivedAt) return false;
  if (doc.status === "published") return actor.permissions.has("view:documents");
  if (actor.permissions.has("view:documents_drafts")) return true;
  return canEditDocument(actor, doc);
}
