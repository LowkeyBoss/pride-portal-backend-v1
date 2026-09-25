import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { documentCollaborators } from "@/db/schema";
import { ApiError, enumValue, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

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
  const [row] = await db
    .insert(documentCollaborators)
    .values({ documentId, staffId, role, createdBy: actor.realAccount.id })
    .onConflictDoUpdate({
      target: [documentCollaborators.documentId, documentCollaborators.staffId],
      set: { role },
    })
    .returning();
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
  const [row] = await db
    .update(documentCollaborators)
    .set({ role })
    .where(
      and(eq(documentCollaborators.documentId, documentId), eq(documentCollaborators.staffId, staffId)),
    )
    .returning();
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
  await db
    .delete(documentCollaborators)
    .where(
      and(eq(documentCollaborators.documentId, documentId), eq(documentCollaborators.staffId, staffId)),
    );
  await audit({ req, actor, action: "documents.collaborator_removed", severity: "moderate", entityId: documentId, metadata: { staffId } });
  return json(req, { ok: true });
});
