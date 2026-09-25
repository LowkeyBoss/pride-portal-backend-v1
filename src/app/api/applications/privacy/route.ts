import { eq } from "drizzle-orm";
import { db } from "@/db";
import { applications } from "@/db/schema";
import { ApiError, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:applications");
  const id = new URL(req.url).searchParams.get("applicationId");
  if (!id) throw new ApiError("bad_request", "`applicationId` is required.");
  const [row] = await db.select().from(applications).where(eq(applications.id, id));
  if (!row) throw new ApiError("not_found", "Application not found.");
  return json(req, { applicationId: row.id, privacy: row.privacy });
});

export const PUT = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:application_privacy");
  const body = await readJson(req);
  const id = str(body, "applicationId", { required: true })!;
  const privacy = (body.privacy ?? {}) as Record<string, unknown>;
  if (typeof privacy !== "object" || Array.isArray(privacy)) {
    throw new ApiError("bad_request", "`privacy` must be an object.");
  }
  const [row] = await db
    .update(applications)
    .set({ privacy, updatedAt: new Date(), updatedBy: actor.realAccount.id })
    .where(eq(applications.id, id))
    .returning();
  if (!row) throw new ApiError("not_found", "Application not found.");
  await audit({ req, actor, action: "applications.privacy_updated", severity: "high", entityId: id });
  return json(req, { applicationId: row.id, privacy: row.privacy });
});
