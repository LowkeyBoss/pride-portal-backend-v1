import { findMany, insertDoc, type BackgroundDoc } from "@/db";
import type { Filter } from "mongodb";
import { ApiError, enumValue, json, newId, readJson, safeJsonObject, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { assertCloudinaryUrl } from "@/lib/media";
import { audit } from "@/lib/services";
import { savedBackgroundDto } from "@/lib/background-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS = ["image", "gif", "video"] as const;
const FITS = ["cover", "contain"] as const;
const INPUT_FIELDS = new Set(["name", "kind", "mediaUrl", "fit", "position", "effects"]);

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:backgrounds");
  const filter: Filter<BackgroundDoc> = {
    archivedAt: null,
    kind: { $in: [...KINDS] },
    $or: [{ shared: true }, { ownerId: actor.account.id }],
  };
  const rows = await findMany<BackgroundDoc>("backgrounds", filter, { sort: { createdAt: -1, _id: -1 } });
  try {
    return json(req, { backgrounds: rows.map((row) => savedBackgroundDto(row as unknown as Record<string, unknown>)) });
  } catch (error) {
    if (error instanceof ApiError && error.code === "bad_gateway") throw error;
    throw new ApiError("bad_gateway", "The backgrounds service returned an invalid list.");
  }
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "upload:media");
  const body = await readJson<Record<string, unknown>>(req);
  const unknown = Object.keys(body).find((key) => !INPUT_FIELDS.has(key));
  if (unknown) throw new ApiError("bad_request", `Unsupported background field: ${unknown}.`);

  const name = str(body, "name", { required: true, max: 120 })!;
  const kind = enumValue(body, "kind", KINDS);
  if (!kind) throw new ApiError("bad_request", "`kind` is required.");
  const mediaUrl = assertCloudinaryUrl(str(body, "mediaUrl", { required: true, max: 2000 })!, "`mediaUrl`");
  const fit = enumValue(body, "fit", FITS);
  if (!fit) throw new ApiError("bad_request", "`fit` is required.");
  const position = str(body, "position", { required: true, max: 120 })!;
  const effects = safeJsonObject(body.effects, "effects", { maxBytes: 20_000, maxDepth: 6, maxKeys: 200 });
  const now = new Date();
  const row = await insertDoc<BackgroundDoc>("backgrounds", {
    _id: newId("bg"),
    name,
    url: mediaUrl,
    publicId: null,
    kind,
    ownerId: actor.account.id,
    shared: false,
    fit,
    position,
    effects,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: actor.realAccount.id,
  });
  await audit({ req, actor, action: "background.created", severity: "low", entityId: row.id });
  return json(req, { background: savedBackgroundDto(row as unknown as Record<string, unknown>) }, 201);
});
