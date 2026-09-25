import { enumValue, json, readJson } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { createUploadGrant, MEDIA_PURPOSES } from "@/lib/media";
import { audit, enforceRateLimit, rateLimitKey } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Mint a short-lived signed Cloudinary direct-upload grant for an
 * authenticated staff member.
 *
 * Frontend flow:
 *   1. POST /api/media/sign { purpose } with credentials -> grant
 *   2. POST the file + grant fields directly to grant.uploadUrl (Cloudinary)
 *   3. Persist the returned asset via POST /api/backgrounds (or the relevant
 *      profile endpoint) with { url, publicId, ... }
 *
 * The API secret never leaves the server; the signature is bound to the exact
 * folder + timestamp, so grants cannot be repurposed.
 */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "upload:media");
  await enforceRateLimit(rateLimitKey(req, "media_sign", actor.realAccount.id), 30, 60 * 1000);

  const body = await readJson(req);
  const purpose = enumValue(body, "purpose", MEDIA_PURPOSES) ?? "media";

  const grant = createUploadGrant(purpose);
  await audit({
    req,
    actor,
    action: "media.upload_granted",
    severity: "low",
    metadata: { purpose },
  });
  return json(req, {
    ...grant,
    // Exact multipart fields the client must send to Cloudinary:
    fields: {
      api_key: grant.apiKey,
      timestamp: String(grant.timestamp),
      folder: grant.folder,
      signature: grant.signature,
    },
  });
});
