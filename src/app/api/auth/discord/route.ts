import { ApiError, corsHeaders } from "@/lib/http";
import { route } from "@/lib/route";
import { signToken } from "@/lib/auth";
import { discordClientId, discordClientSecret, discordRedirectUri } from "@/lib/env";
import { enforceRateLimit, rateLimitKey } from "@/lib/services";
import { randomBytes } from "crypto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const clientId = discordClientId();
  if (!clientId || !discordClientSecret()) {
    throw new ApiError("not_implemented", "Discord OAuth is not configured.");
  }
  await enforceRateLimit(rateLimitKey(req, "discord_start"), 20, 10 * 60 * 1000);

  const url = new URL(req.url);
  const requestedReturn = url.searchParams.get("returnTo") ?? "/";
  // Only relative return paths are permitted.
  const returnTo = requestedReturn.startsWith("/") && !requestedReturn.startsWith("//")
    ? requestedReturn
    : "/";

  const state = signToken(
    JSON.stringify({ n: randomBytes(12).toString("hex"), exp: Date.now() + 5 * 60 * 1000, returnTo }),
  );

  const authorize = new URL("https://discord.com/api/oauth2/authorize");
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("redirect_uri", discordRedirectUri(new URL(req.url).origin));
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("scope", "identify email");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("prompt", "consent");

  return new Response(null, {
    status: 302,
    headers: { ...corsHeaders(req), Location: authorize.toString() },
  });
});
