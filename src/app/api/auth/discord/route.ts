import { ApiError, corsHeaders } from "@/lib/http";
import { route } from "@/lib/route";
import { signToken } from "@/lib/auth";
import { randomBytes } from "crypto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function discordRedirectUri(req: Request) {
  return (
    process.env.DISCORD_REDIRECT_URI ??
    `${new URL(req.url).origin}/api/auth/discord/callback`
  );
}

export const GET = route(async (req: Request) => {
  const clientId = process.env.DISCORD_CLIENT_ID;
  if (!clientId || !process.env.DISCORD_CLIENT_SECRET) {
    throw new ApiError("not_implemented", "Discord OAuth is not configured.");
  }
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
  authorize.searchParams.set("redirect_uri", discordRedirectUri(req));
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("scope", "identify email");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("prompt", "consent");

  return new Response(null, {
    status: 302,
    headers: { ...corsHeaders(req), Location: authorize.toString() },
  });
});
