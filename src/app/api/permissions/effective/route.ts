import { createHash } from "node:crypto";
import { json } from "@/lib/http";
import { route } from "@/lib/route";
import { ACCESS_TOKEN_TTL_MS, IDLE_TIMEOUT_MS, requireActor } from "@/lib/auth";
import { frontendPermissionCatalog } from "@/lib/permissions";
import { readPermissionRevision } from "@/lib/permission-revision";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  const now = Date.now();
  const absolute = new Date(actor.session.absoluteExpiresAt).getTime();
  const tokenExpiresAt = new Date(
    Math.min(actor.tokenExpiresAt?.getTime() ?? now + ACCESS_TOKEN_TTL_MS, absolute),
  ).toISOString();
  const sessionExpiresAt = new Date(
    Math.min(new Date(actor.session.lastSeenAt).getTime() + IDLE_TIMEOUT_MS, absolute),
  ).toISOString();
  const permissions = [...actor.permissions].sort();
  const dataRevision = await readPermissionRevision();
  const revision = createHash("sha256")
    .update([
      dataRevision,
      actor.account.id,
      actor.rank,
      actor.account.status,
      actor.realAccount.tokenVersion,
      actor.invalidImpersonation ? "invalid" : "valid",
      ...permissions,
    ].join("\0"))
    .digest("hex");
  const impersonating = actor.impersonating || actor.invalidImpersonation;
  const impersonationId = impersonating ? actor.session.impersonatingId : null;

  return json(req, {
    user: {
      id: actor.account.id,
      rank: actor.rank,
      accountStatus: actor.account.status,
      tokenVersion: actor.realAccount.tokenVersion,
      tokenExpiresAt,
      sessionExpiresAt,
    },
    impersonating: impersonating && impersonationId ? { id: impersonationId } : null,
    impersonationMode: impersonating ? actor.impersonationMode : null,
    impersonationId,
    invalidImpersonation: actor.invalidImpersonation,
    permissions,
    revision,
    catalog: frontendPermissionCatalog(),
  });
});
