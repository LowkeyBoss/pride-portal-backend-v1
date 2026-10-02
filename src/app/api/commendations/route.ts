import { findMany, insertDoc, type CommendationDoc } from "@/db";
import { ApiError, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertStaffExists, audit, notifyStaff, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:commendations");
  const staffId = new URL(req.url).searchParams.get("staffId");
  const rows = await findMany<CommendationDoc>(
    "commendations",
    { archivedAt: null, ...(staffId ? { staffId } : {}) },
    { sort: { createdAt: -1 } },
  );
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:commendations");
  const body = await readJson(req);
  const staffId = str(body, "staffId", { required: true })!;
  if (staffId === actor.account.id) throw new ApiError("forbidden", "You cannot commend yourself.");
  await assertStaffExists(staffId);
  const row = await insertDoc<CommendationDoc>("commendations", {
    _id: newId("comm"),
    staffId,
    teamId: str(body, "teamId") ?? null,
    message: str(body, "message", { required: true, max: 2000 })!,
    archivedAt: null,
    createdAt: new Date(),
    createdBy: actor.realAccount.id,
  });
  await recordActivity({
    staffId,
    kind: "commendation",
    message: "Received a commendation",
    actorId: actor.realAccount.id,
  });
  await notifyStaff({
    staffId,
    actorId: actor.realAccount.id,
    // `commendation` is not one of the contract's notification types; the bell
    // renders this as a system notification and the title carries the detail.
    kind: "system",
    title: "You received a commendation",
    body: row.message,
  });
  await audit({ req, actor, action: "commendations.created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});
