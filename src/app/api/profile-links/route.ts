import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { profileLinks } from "@/db/schema";
import { ApiError, intValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Host allow-list: only these public services may be linked. */
const ALLOWED_HOSTS = [
  "discord.com",
  "discord.gg",
  "github.com",
  "gitlab.com",
  "twitch.tv",
  "youtube.com",
  "x.com",
  "twitter.com",
  "bsky.app",
  "mastodon.social",
  "tumblr.com",
  "instagram.com",
  "reddit.com",
  "linkedin.com",
  "steamcommunity.com",
  "ko-fi.com",
  "patreon.com",
  "carrd.co",
  "notion.site",
];

function validateUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError("bad_request", "`url` must be a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ApiError("bad_request", "Only HTTP(S) links are allowed.");
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const allowed = ALLOWED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  if (!allowed) throw new ApiError("bad_request", "That host is not on the profile link allow-list.");
  return url.toString();
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:profile_links");
  const staffId = new URL(req.url).searchParams.get("staffId") ?? actor.account.id;
  const rows = await db
    .select()
    .from(profileLinks)
    .where(eq(profileLinks.staffId, staffId))
    .orderBy(asc(profileLinks.orderIndex));
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:profile_links");
  const body = await readJson(req);
  const [row] = await db
    .insert(profileLinks)
    .values({
      id: newId("plink"),
      staffId: actor.account.id,
      label: str(body, "label", { required: true, max: 60 })!,
      url: validateUrl(str(body, "url", { required: true, max: 500 })!),
      orderIndex: intValue(body, "orderIndex") ?? 0,
    })
    .returning();
  await audit({ req, actor, action: "profile_links.created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:profile_links");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const [existing] = await db.select().from(profileLinks).where(eq(profileLinks.id, id));
  if (!existing || existing.staffId !== actor.account.id) {
    throw new ApiError("not_found", "Profile link not found.");
  }
  const url = str(body, "url", { max: 500 });
  const label = str(body, "label", { max: 60 });
  const orderIndex = intValue(body, "orderIndex");
  const [row] = await db
    .update(profileLinks)
    .set({
      ...(label ? { label } : {}),
      ...(url ? { url: validateUrl(url) } : {}),
      ...(orderIndex !== undefined ? { orderIndex } : {}),
      updatedAt: new Date(),
    })
    .where(eq(profileLinks.id, id))
    .returning();
  return json(req, row);
});

export const DELETE = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:profile_links");
  const id = new URL(req.url).searchParams.get("id");
  if (!id) throw new ApiError("bad_request", "`id` is required.");
  const [existing] = await db.select().from(profileLinks).where(eq(profileLinks.id, id));
  if (!existing || existing.staffId !== actor.account.id) {
    throw new ApiError("not_found", "Profile link not found.");
  }
  await db.delete(profileLinks).where(eq(profileLinks.id, id));
  return json(req, { ok: true });
});
