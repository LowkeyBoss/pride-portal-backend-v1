import {
  countDocs,
  deleteOneDoc,
  edgeId,
  findById,
  insertDoc,
  isDupKeyError,
  type SuggestionDoc,
  type SuggestionVoteDoc,
} from "@/db";
import { ApiError, json } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function voteCount(id: string) {
  return countDocs<SuggestionVoteDoc>("suggestionVotes", { suggestionId: id });
}

export const POST = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "vote:suggestions");
  const { id } = await ctx.params;
  const suggestion = await findById<SuggestionDoc>("suggestions", id);
  if (!suggestion || suggestion.archivedAt) throw new ApiError("not_found", "Suggestion not found.");

  // One vote per staff member is enforced by the composite _id.
  try {
    await insertDoc<SuggestionVoteDoc>("suggestionVotes", {
      _id: edgeId(id, actor.account.id),
      suggestionId: id,
      staffId: actor.account.id,
      value: 1,
      createdAt: new Date(),
    });
  } catch (err) {
    if (isDupKeyError(err)) throw new ApiError("conflict", "You have already voted on this suggestion.");
    throw err;
  }
  return json(req, { ok: true, votes: await voteCount(id) }, 201);
});

export const DELETE = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "vote:suggestions");
  const { id } = await ctx.params;
  await deleteOneDoc<SuggestionVoteDoc>("suggestionVotes", {
    suggestionId: id,
    staffId: actor.account.id,
  });
  return json(req, { ok: true, votes: await voteCount(id) });
});
