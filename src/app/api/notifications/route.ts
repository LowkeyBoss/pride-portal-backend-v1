import {
  findById,
  findMany,
  updateById,
  updateManyDocs,
  type NotificationDoc,
} from "@/db";
import { ApiError, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { notificationDto } from "@/lib/notification-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:notifications");
  const rows = await findMany<NotificationDoc>(
    "notifications",
    { staffId: actor.account.id },
    { sort: { createdAt: -1, _id: -1 } },
  );
  try {
    return json(req, { notifications: rows.map((row) => notificationDto(row as unknown as Record<string, unknown>)) });
  } catch (error) {
    if (error instanceof ApiError && error.code === "bad_gateway") throw error;
    throw new ApiError("bad_gateway", "The notifications service returned an invalid list.");
  }
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:notifications");
  const body = await readJson(req);
  const action = str(body, "action", { required: true, max: 20 });
  const allowed = action === "read-all" ? ["action"] : ["action", "id"];
  const unknown = Object.keys(body).find((key) => !allowed.includes(key));
  if (unknown) throw new ApiError("bad_request", `Unsupported notification field: ${unknown}.`);

  if (action === "read-all") {
    await updateManyDocs<NotificationDoc>(
      "notifications",
      { staffId: actor.account.id, readAt: null },
      { readAt: new Date() },
    );
    return json(req, { ok: true });
  }
  if (action !== "read") throw new ApiError("bad_request", "`action` must be read or read-all.");

  const id = str(body, "id", { required: true, max: 160 })!;
  const existing = await findById<NotificationDoc>("notifications", id);
  if (!existing || existing.staffId !== actor.account.id) {
    throw new ApiError("not_found", "Notification not found.");
  }
  await updateById("notifications", id, { readAt: existing.readAt ?? new Date() });
  return json(req, { ok: true });
});
