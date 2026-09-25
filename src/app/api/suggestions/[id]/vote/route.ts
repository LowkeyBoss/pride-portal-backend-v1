import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { suggestionVotes, suggestions } from "@/db/schema";
import { ApiError, json } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function voteCount(id: string) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(suggestionVotes)
    .where(eq(suggestionVotes.suggestionId, id));
  return row?.count ?? 0;
}

export const POST = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "vote:suggestions");
  const { id } = await ctx.params;
  const [suggestion] = await db.select().from(suggestions).where(eq(suggestions.id, id));
  if (!suggestion || suggestion.archivedAt) throw new ApiError("not_found", "Suggestion not found.");

  // One vote per staff member is enforced by the composite primary key.
  const inserted = await db
    .insert(suggestionVotes)
    .values({ suggestionId: id, staffId: actor.account.id, value: 1 })
    .onConflictDoNothing()
    .returning();
  if (!inserted.length) throw new ApiError("conflict", "You have already voted on this suggestion.");
  return json(req, { ok: true, votes: await voteCount(id) }, 201);
});

export const DELETE = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "vote:suggestions");
  const { id } = await ctx.params;
  await db
    .delete(suggestionVotes)
    .where(and(eq(suggestionVotes.suggestionId, id), eq(suggestionVotes.staffId, actor.account.id)));
  return json(req, { ok: true, votes: await voteCount(id) });
});
