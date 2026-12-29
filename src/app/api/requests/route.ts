import { findById, findMany, insertDoc, updateById, type StaffRequestDoc } from "@/db";
import { ApiError, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit, notifyStaff, recordActivity } from "@/lib/services";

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

  const rows = await findMany<StaffRequestDoc>(
    "requests",
    {
      archivedAt: null,
      ...(canSeeAll ? {} : { staffId: actor.account.id }),
      ...(status ? { status } : {}),
    },
    { sort: { createdAt: -1 } },
  );
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:requests");
  const body = await readJson(req);
  const now = new Date();
  const row = await insertDoc<StaffRequestDoc>("requests", {
    _id: newId("req"),
    staffId: actor.account.id,
    type: enumValue(body, "type", TYPES) ?? "general",
    title: str(body, "title", { required: true, max: 200 })!,
    body: str(body, "body", { max: 5000 }) ?? "",
    status: "open",
    resolutionNote: null,
    resolvedBy: null,
    resolvedAt: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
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
  const title = str(body, "title", { max: 200 });

  const existing = await findById<StaffRequestDoc>("requests", id);
  if (!existing || existing.archivedAt) throw new ApiError("not_found", "Request not found.");
  const own = existing.staffId === actor.account.id;

  if (!own) requirePermission(actor, "manage:requests");
  if (own && status && status !== "cancelled") {
    // Requesters may only cancel their own request; resolution requires management.
    throw new ApiError("forbidden", "You cannot resolve your own request.");
  }
  if (own && note !== undefined) {
    // The resolution note is the MANAGERS' answer to the request. A requester
    // (or a manager acting on their own request) must not be able to write it.
    throw new ApiError("forbidden", "Only another request manager can write a resolution note.");
  }
  if (own && !actor.permissions.has("create:requests")) {
    throw new ApiError("forbidden", "Missing required permission: create:requests.");
  }

  const resolving = status && ["approved", "denied"].includes(status);
  const row = await updateById("requests", id, {
    ...(status ? { status } : {}),
    ...(note !== undefined ? { resolutionNote: note } : {}),
    ...(resolving && !existing.resolvedAt ? { resolvedBy: actor.realAccount.id, resolvedAt: new Date() } : {}),
    ...(title && own ? { title } : {}),
    updatedAt: new Date(),
    updatedBy: actor.realAccount.id,
  });
  if (!row) throw new ApiError("not_found", "Request not found.");
  if (!own && (status || note !== undefined)) {
    await notifyStaff({
      staffId: existing.staffId,
      actorId: actor.realAccount.id,
      kind: "request",
      title: status
        ? `Your request was marked ${status.replace("_", " ")}`
        : "A manager responded to your request",
      body: existing.title,
    });
  }
  await audit({ req, actor, action: "requests.updated", severity: "moderate", entityId: id, metadata: { status } });
  return json(req, row);
});
