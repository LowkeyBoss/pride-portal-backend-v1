import { findMany, insertDoc, type BackgroundDoc } from "@/db";
import { boolValue, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertCloudinaryUrl, assertPublicId } from "@/lib/media";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS = ["background", "avatar", "banner", "media"] as const;

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:backgrounds");
  const kind = new URL(req.url).searchParams.get("kind");
  const rows = await findMany<BackgroundDoc>(
    "backgrounds",
    {
      archivedAt: null,
      ...(kind ? { kind } : {}),
      $or: [{ shared: true }, { ownerId: actor.account.id }],
    },
    { sort: { createdAt: -1 } },
  );
  return json(req, { items: rows, nextCursor: null });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "upload:media");
  const body = await readJson(req);
  const url = assertCloudinaryUrl(str(body, "url", { required: true, max: 700 })!);
  const shared = boolValue(body, "shared") ?? false;
  if (shared) requirePermission(actor, "manage:backgrounds");

  const now = new Date();
  const row = await insertDoc<BackgroundDoc>("backgrounds", {
    _id: newId("bg"),
    name: str(body, "name", { required: true, max: 120 })!,
    url,
    publicId: assertPublicId(str(body, "publicId", { max: 200 })),
    kind: enumValue(body, "kind", KINDS) ?? "background",
    ownerId: actor.account.id,
    shared,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "media.created", severity: "low", entityId: row.id });
  return json(req, row, 201);
});
