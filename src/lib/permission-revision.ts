import { findById, findOneAndUpdateGet, insertDoc, isDupKeyError, type PermissionRevisionDoc } from "@/db";
import { ApiError, newId } from "@/lib/http";
import type { ClientSession } from "mongodb";

const REVISION_ID = "current";

export function expectedPermissionRevision(req: Request): string {
  const raw = req.headers.get("if-match")?.trim();
  if (!raw) throw new ApiError("precondition_required", "An If-Match permission revision is required.");
  const revision = raw.replace(/^W\//, "").replace(/^"|"$/g, "");
  if (!revision || revision === "*") {
    throw new ApiError("bad_request", "If-Match must contain a permission revision.");
  }
  return revision;
}

export async function readPermissionRevision(session?: ClientSession): Promise<string> {
  const current = await findById<PermissionRevisionDoc>("permissionRevisions", REVISION_ID, session);
  if (current) return current.revision;
  try {
    await insertDoc<PermissionRevisionDoc>("permissionRevisions", {
      _id: REVISION_ID,
      revision: "r0",
      updatedAt: new Date(0),
      updatedBy: null,
    }, session);
    return "r0";
  } catch (err) {
    if (!isDupKeyError(err)) throw err;
    const raced = await findById<PermissionRevisionDoc>("permissionRevisions", REVISION_ID);
    if (raced) return raced.revision;
    throw err;
  }
}

/**
 * Atomically compare-and-swap the single permission revision document. Every
 * permission mutation must call this inside its transaction before modifying
 * overrides, making stale If-Match writes conflict even when they target
 * different override rows.
 */
export async function advancePermissionRevision(
  expected: string,
  actorId: string,
  session?: ClientSession,
): Promise<string> {
  const current = await readPermissionRevision(session);
  if (current !== expected) throw staleRevision();
  const next = newId("rev");
  const updated = await findOneAndUpdateGet<PermissionRevisionDoc>(
    "permissionRevisions",
    { _id: REVISION_ID, revision: expected },
    { revision: next, updatedAt: new Date(), updatedBy: actorId },
    session,
  );
  if (!updated) throw staleRevision();
  return next;
}

export function staleRevision(): ApiError {
  return new ApiError("conflict", "Permission settings changed since they were loaded. Refresh and try again.");
}
