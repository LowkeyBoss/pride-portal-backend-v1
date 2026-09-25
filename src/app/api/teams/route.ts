import { asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { teams } from "@/db/schema";
import { ApiError, json, newId, readJson, str } from "@/lib/http";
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
  const rows = await db.select().from(teams).orderBy(asc(teams.name));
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
  const [existing] = await db.select().from(teams).where(eq(teams.slug, slug));
  if (existing) throw new ApiError("conflict", "A team with that slug already exists.");
  const [row] = await db
    .insert(teams)
    .values({
      id: newId("team"),
      slug,
      name: str(body, "name", { required: true, max: 100 })!,
      description: str(body, "description", { max: 1000 }) ?? "",
      color: str(body, "color", { max: 20 }) ?? null,
      leadId: str(body, "leadId") ?? null,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();
  await audit({ req, actor, action: "teams.created", severity: "high", entityId: row.id });
  return json(req, row, 201);
});
