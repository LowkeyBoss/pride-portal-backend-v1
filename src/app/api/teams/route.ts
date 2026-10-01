import { findMany, findOne, insertDoc, type TeamDoc } from "@/db";
import { ApiError, json, newId, readJson, str } from "@/lib/http";
import { assertStaffExists } from "@/lib/services";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:teams");
  const includeArchived = new URL(req.url).searchParams.get("includeArchived") === "true";
  const rows = await findMany<TeamDoc>("teams", {}, { sort: { name: 1 } });
  return json(req, {
    items: includeArchived ? rows : rows.filter((r) => !r.archivedAt),
    nextCursor: null,
  });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:teams"); // Owner-only
  const body = await readJson(req);
  const slug = str(body, "slug", { required: true, max: 60 })!.toLowerCase();
  const existing = await findOne<TeamDoc>("teams", { slug });
  if (existing) throw new ApiError("conflict", "A team with that slug already exists.");
  const leadId = str(body, "leadId") ?? null;
  if (leadId) await assertStaffExists(leadId);
  const now = new Date();
  const row = await insertDoc<TeamDoc>("teams", {
    _id: newId("team"),
    slug,
    name: str(body, "name", { required: true, max: 100 })!,
    description: str(body, "description", { max: 1000 }) ?? "",
    color: str(body, "color", { max: 20 }) ?? null,
    leadId,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "teams.created", severity: "high", entityId: row.id });
  return json(req, row, 201);
});
