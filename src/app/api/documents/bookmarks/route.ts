import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { documentBookmarks } from "@/db/schema";
import { boolValue, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:documents");
  const rows = await db
    .select()
    .from(documentBookmarks)
    .where(eq(documentBookmarks.staffId, actor.account.id));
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

  const [existing] = await db
    .select()
    .from(documentBookmarks)
    .where(
      and(eq(documentBookmarks.documentId, documentId), eq(documentBookmarks.staffId, actor.account.id)),
    );
  const shouldExist = bookmarked ?? !existing;

  if (shouldExist && !existing) {
    await db.insert(documentBookmarks).values({ documentId, staffId: actor.account.id });
  } else if (!shouldExist && existing) {
    await db
      .delete(documentBookmarks)
      .where(
        and(eq(documentBookmarks.documentId, documentId), eq(documentBookmarks.staffId, actor.account.id)),
      );
  }
  return json(req, { documentId, bookmarked: shouldExist });
});
