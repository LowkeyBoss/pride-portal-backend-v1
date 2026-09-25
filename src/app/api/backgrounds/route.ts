import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { backgrounds } from "@/db/schema";
import { ApiError, boolValue, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS = ["background", "avatar", "banner", "media"] as const;

function assertCloudinaryUrl(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ApiError("bad_request", "`url` must be a valid URL.");
  }
  if (parsed.protocol !== "https:") throw new ApiError("bad_request", "Media URLs must use HTTPS.");
  if (!/(^|\.)res\.cloudinary\.com$/.test(parsed.hostname)) {
    throw new ApiError("bad_request", "Media must be hosted on Cloudinary.");
  }
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:backgrounds");
  const kind = new URL(req.url).searchParams.get("kind");
  const rows = await db
    .select()
    .from(backgrounds)
    .where(
      and(
        isNull(backgrounds.archivedAt),
        kind ? eq(backgrounds.kind, kind) : sql`true`,
        or(eq(backgrounds.shared, true), eq(backgrounds.ownerId, actor.account.id)),
      ),
    )
    .orderBy(desc(backgrounds.createdAt));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "upload:media");
  const body = await readJson(req);
  const url = str(body, "url", { required: true, max: 700 })!;
  assertCloudinaryUrl(url);
  const shared = boolValue(body, "shared") ?? false;
  if (shared) requirePermission(actor, "manage:backgrounds");

  const [row] = await db
    .insert(backgrounds)
    .values({
      id: newId("bg"),
      name: str(body, "name", { required: true, max: 120 })!,
      url,
      publicId: str(body, "publicId", { max: 200 }) ?? null,
      kind: enumValue(body, "kind", KINDS) ?? "background",
      ownerId: actor.account.id,
      shared,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();
  await audit({ req, actor, action: "media.created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});
