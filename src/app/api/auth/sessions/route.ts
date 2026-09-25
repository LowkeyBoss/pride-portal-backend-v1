import {
  findById,
  findMany,
  updateById,
  updateManyDocs,
  type StaffSession,
  type StaffSessionDoc,
} from "@/db";
import { ApiError, json, readJson, str, boolValue } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function shape(row: StaffSession, currentId: string) {
  return {
    id: row.id,
    current: row.id === currentId,
    label: row.label,
    userAgent: row.userAgent,
    ip: row.ip,
    trusted: row.trusted,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    absoluteExpiresAt: row.absoluteExpiresAt,
    revokedAt: row.revokedAt,
    impersonating: Boolean(row.impersonatingId),
  };
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  const rows = await findMany<StaffSessionDoc>(
    "staffSessions",
    { staffId: actor.realAccount.id, revokedAt: null },
    { sort: { lastSeenAt: -1 } },
  );
  return json(req, { items: rows.map((r) => shape(r, actor.sessionId)), nextCursor: null });
});

/** Revoke every session other than the current one. */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  await updateManyDocs<StaffSessionDoc>(
    "staffSessions",
    { staffId: actor.realAccount.id, _id: { $ne: actor.sessionId }, revokedAt: null },
    { revokedAt: new Date() },
  );
  await audit({ req, actor, action: "auth.sessions_revoked_all", severity: "high" });
  return json(req, { ok: true });
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const label = str(body, "label", { max: 80 });
  const trusted = boolValue(body, "trusted");

  const row = await findById<StaffSessionDoc>("staffSessions", id);
  if (!row || row.staffId !== actor.realAccount.id) throw new ApiError("not_found", "Session not found.");

  await updateById("staffSessions", id, {
    ...(label !== undefined ? { label } : {}),
    ...(trusted !== undefined ? { trusted } : {}),
  });
  return json(req, { ok: true });
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const row = await findById<StaffSessionDoc>("staffSessions", id);
  if (!row || row.staffId !== actor.realAccount.id) throw new ApiError("not_found", "Session not found.");
  await updateById("staffSessions", id, { revokedAt: new Date() });
  await audit({ req, actor, action: "auth.session_revoked", severity: "moderate", entityId: id });
  return json(req, { ok: true });
});
