import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { requests } from "@/db/schema";
import { ApiError, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TYPES = ["leave", "resource", "access", "general"] as const;
const STATUSES = ["open", "in_review", "approved", "denied", "cancelled"] as const;

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:requests");
  const url = new URL(req.url);
  const status = url.searchParams.get("status");
  const canSeeAll = actor.permissions.has("view:requests_all");

  const rows = await db
    .select()
    .from(requests)
    .where(
      and(
        isNull(requests.archivedAt),
        canSeeAll ? sql`true` : eq(requests.staffId, actor.account.id),
        status ? eq(requests.status, status) : sql`true`,
      ),
    )
    .orderBy(desc(requests.createdAt));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:requests");
  const body = await readJson(req);
  const [row] = await db
    .insert(requests)
    .values({
      id: newId("req"),
      staffId: actor.account.id,
      type: enumValue(body, "type", TYPES) ?? "general",
      title: str(body, "title", { required: true, max: 200 })!,
      body: str(body, "body", { max: 5000 }) ?? "",
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();
  await recordActivity({
    staffId: actor.account.id,
    kind: "request",
    message: `Submitted a request: ${row.title}`,
    actorId: actor.realAccount.id,
  });
  await audit({ req, actor, action: "requests.created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const status = enumValue(body, "status", STATUSES);
  const note = str(body, "resolutionNote", { max: 2000 });

  const [existing] = await db.select().from(requests).where(eq(requests.id, id));
  if (!existing || existing.archivedAt) throw new ApiError("not_found", "Request not found.");
  const own = existing.staffId === actor.account.id;

  if (!own) requirePermission(actor, "manage:requests");
  if (own && status && status !== "cancelled") {
    // Requesters may only cancel their own request; resolution requires management.
    throw new ApiError("forbidden", "You cannot resolve your own request.");
  }
  if (own && !actor.permissions.has("create:requests")) {
    throw new ApiError("forbidden", "Missing required permission: create:requests.");
  }

  const resolving = status && ["approved", "denied"].includes(status);
  const [row] = await db
    .update(requests)
    .set({
      ...(status ? { status } : {}),
      ...(note !== undefined ? { resolutionNote: note } : {}),
      ...(resolving ? { resolvedBy: actor.realAccount.id, resolvedAt: new Date() } : {}),
      ...(str(body, "title", { max: 200 }) && own ? { title: str(body, "title")! } : {}),
      updatedAt: new Date(),
      updatedBy: actor.realAccount.id,
    })
    .where(eq(requests.id, id))
    .returning();
  await audit({ req, actor, action: "requests.updated", severity: "moderate", entityId: id, metadata: { status } });
  return json(req, row);
});
