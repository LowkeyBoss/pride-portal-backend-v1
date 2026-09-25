import {
  findById,
  findMany,
  insertDoc,
  updateById,
  type SuggestionDoc,
  type SuggestionVoteDoc,
} from "@/db";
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
  const rows = await findMany<SuggestionDoc>(
    "suggestions",
    { archivedAt: null, ...(status ? { status } : {}) },
    { sort: { createdAt: -1 } },
  );
  const ids = rows.map((r) => r.id);
  const votes = ids.length
    ? await findMany<SuggestionVoteDoc>("suggestionVotes", { suggestionId: { $in: ids } })
    : [];
  const countById = new Map<string, number>();
  const votedByMe = new Set<string>();
  for (const v of votes) {
    countById.set(v.suggestionId, (countById.get(v.suggestionId) ?? 0) + 1);
    if (v.staffId === actor.account.id) votedByMe.add(v.suggestionId);
  }
  return json(req, {
    items: rows.map((r) => ({ ...r, votes: countById.get(r.id) ?? 0, votedByMe: votedByMe.has(r.id) })),
    nextCursor: null,
  });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:suggestions");
  const body = await readJson(req);
  const now = new Date();
  const row = await insertDoc<SuggestionDoc>("suggestions", {
    _id: newId("sug"),
    staffId: actor.account.id,
    title: str(body, "title", { required: true, max: 200 })!,
    body: str(body, "body", { max: 5000 }) ?? "",
    status: "open",
    statusNote: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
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
  const statusNote = str(body, "statusNote", { max: 2000 });
  const existing = await findById<SuggestionDoc>("suggestions", id);
  if (!existing) throw new ApiError("not_found", "Suggestion not found.");
  const row = await updateById("suggestions", id, {
    ...(status ? { status } : {}),
    ...(statusNote !== undefined ? { statusNote } : {}),
    updatedAt: new Date(),
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "suggestions.updated", severity: "low", entityId: id, metadata: { status } });
  return json(req, row);
});
