import { and, desc, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { staffSessions } from "@/db/schema";
import { ApiError, json, readJson, str, boolValue } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function shape(row: typeof staffSessions.$inferSelect, currentId: string) {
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
  const rows = await db
    .select()
    .from(staffSessions)
    .where(and(eq(staffSessions.staffId, actor.realAccount.id), isNull(staffSessions.revokedAt)))
    .orderBy(desc(staffSessions.lastSeenAt));
  return json(req, { items: rows.map((r) => shape(r, actor.sessionId)), nextCursor: null });
});

/** Revoke every session other than the current one. */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  await db
    .update(staffSessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(staffSessions.staffId, actor.realAccount.id),
        ne(staffSessions.id, actor.sessionId),
        isNull(staffSessions.revokedAt),
      ),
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

  const [row] = await db.select().from(staffSessions).where(eq(staffSessions.id, id));
  if (!row || row.staffId !== actor.realAccount.id) throw new ApiError("not_found", "Session not found.");

  await db
    .update(staffSessions)
    .set({ ...(label !== undefined ? { label } : {}), ...(trusted !== undefined ? { trusted } : {}) })
    .where(eq(staffSessions.id, id));
  return json(req, { ok: true });
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const [row] = await db.select().from(staffSessions).where(eq(staffSessions.id, id));
  if (!row || row.staffId !== actor.realAccount.id) throw new ApiError("not_found", "Session not found.");
  await db.update(staffSessions).set({ revokedAt: new Date() }).where(eq(staffSessions.id, id));
  await audit({ req, actor, action: "auth.session_revoked", severity: "moderate", entityId: id });
  return json(req, { ok: true });
});
