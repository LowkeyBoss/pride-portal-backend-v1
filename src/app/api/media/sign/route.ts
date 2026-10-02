import { ApiError, intValue, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { createUploadGrant } from "@/lib/media";
import { audit, enforceRateLimit, rateLimitKey } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MEDIA_KINDS = ["image", "gif", "video"] as const;
const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "upload:media");
  await enforceRateLimit(rateLimitKey(req, "media_sign", actor.realAccount.id), 30, 60 * 1000);

  const body = await readJson<Record<string, unknown>>(req);
  const kind = str(body, "kind", { required: true, max: 20 });
  if (!(MEDIA_KINDS as readonly string[]).includes(kind!)) {
    throw new ApiError("bad_request", "`kind` must be image, gif, or video.");
  }
  const size = body.size;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) {
    throw new ApiError("bad_request", "`size` must be a positive integer number of bytes.");
  }
  const mime = str(body, "mime", { required: true, max: 100 })!.toLowerCase();
  validateAsset(kind as (typeof MEDIA_KINDS)[number], size, mime);

  const grant = createUploadGrant("background");
  const url = kind === "video" ? grant.uploadUrl.replace("/image/upload", "/video/upload") : grant.uploadUrl;
  const fields = {
    api_key: grant.apiKey,
    timestamp: String(grant.timestamp),
    folder: grant.folder,
    signature: grant.signature,
  };
  await audit({
    req,
    actor,
    action: "media.upload_granted",
    severity: "low",
    metadata: { kind, mime, size },
  });
  return json(req, { url, fields });
});

function validateAsset(kind: (typeof MEDIA_KINDS)[number], size: number, mime: string): void {
  if (kind === "image") {
    if (!IMAGE_MIMES.has(mime)) throw new ApiError("bad_request", "Image MIME type must be JPEG, PNG, WebP, or AVIF.");
    if (size > 4 * 1024 * 1024) throw new ApiError("payload_too_large", "Image uploads are limited to 4 MB.");
  } else if (kind === "gif") {
    if (mime !== "image/gif") throw new ApiError("bad_request", "GIF uploads must use image/gif.");
    if (size > 25 * 1024 * 1024) throw new ApiError("payload_too_large", "GIF uploads are limited to 25 MB.");
  } else {
    if (mime !== "video/mp4") throw new ApiError("bad_request", "Video uploads must use video/mp4.");
    if (size > 100 * 1024 * 1024) throw new ApiError("payload_too_large", "Video uploads are limited to 100 MB.");
  }
}
