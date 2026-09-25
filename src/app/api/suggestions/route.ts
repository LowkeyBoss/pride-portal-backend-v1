import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { suggestionVotes, suggestions } from "@/db/schema";
import { ApiError, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES = ["open", "planned", "implemented", "declined"] as const;

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:suggestions");
  const status = new URL(req.url).searchParams.get("status");
  const rows = await db
    .select({
      suggestion: suggestions,
      votes: sql<number>`(select count(*)::int from ${suggestionVotes} v where v.suggestion_id = ${suggestions.id})`,
      voted: sql<boolean>`exists(select 1 from ${suggestionVotes} v where v.suggestion_id = ${suggestions.id} and v.staff_id = ${actor.account.id})`,
    })
    .from(suggestions)
    .where(and(isNull(suggestions.archivedAt), status ? eq(suggestions.status, status) : sql`true`))
    .orderBy(desc(suggestions.createdAt));
  return json(req, {
    items: rows.map((r) => ({ ...r.suggestion, votes: r.votes, votedByMe: r.voted })),
    nextCursor: null,
  });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:suggestions");
  const body = await readJson(req);
  const [row] = await db
    .insert(suggestions)
    .values({
      id: newId("sug"),
      staffId: actor.account.id,
      title: str(body, "title", { required: true, max: 200 })!,
      body: str(body, "body", { max: 5000 }) ?? "",
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();
  await audit({ req, actor, action: "suggestions.created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:suggestions");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const status = enumValue(body, "status", STATUSES);
  const [row] = await db
    .update(suggestions)
    .set({
      ...(status ? { status } : {}),
      ...(str(body, "statusNote", { max: 2000 }) !== undefined
        ? { statusNote: str(body, "statusNote", { max: 2000 })! }
        : {}),
      updatedAt: new Date(),
      updatedBy: actor.realAccount.id,
    })
    .where(eq(suggestions.id, id))
    .returning();
  if (!row) throw new ApiError("not_found", "Suggestion not found.");
  await audit({ req, actor, action: "suggestions.updated", severity: "low", entityId: id, metadata: { status } });
  return json(req, row);
});
