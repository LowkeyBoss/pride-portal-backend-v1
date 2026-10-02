import { ApiError, corsHeaders } from "@/lib/http";
import { route } from "@/lib/route";
import { signToken } from "@/lib/auth";
import { cookieDomain, discordClientId, discordClientSecret, discordRedirectUri, frontendBaseUrl } from "@/lib/env";
import { enforceRateLimit, rateLimitKey } from "@/lib/services";
import { randomBytes } from "crypto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATE_COOKIE = "ph_discord_state";

function sanitizeNext(raw: string | null): string {
  const base = frontendBaseUrl();
  const candidate = raw ?? "/dashboard";
  if (!candidate.startsWith("/") || candidate.startsWith("//") || candidate.includes("\\")) return "/dashboard";
  try {
    const resolved = new URL(candidate, base);
    const baseOrigin = new URL(base).origin;
    return resolved.origin === baseOrigin
      ? `${resolved.pathname}${resolved.search}${resolved.hash}`
      : "/dashboard";
  } catch {
    return "/dashboard";
  }
}

function stateCookie(value: string): string {
  const production = process.env.NODE_ENV === "production";
  const parts = [
    `${STATE_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "Max-Age=300",
    `SameSite=${production ? "None" : "Lax"}`,
  ];
  if (production) parts.push("Secure");
  const domain = cookieDomain();
  if (domain) parts.push(`Domain=${domain}`);
  return parts.join("; ");
}

export const GET = route(async (req: Request) => {
  const clientId = discordClientId();
  if (!clientId || !discordClientSecret()) {
    throw new ApiError("service_unavailable", "Discord OAuth is not configured.");
  }
  await enforceRateLimit(rateLimitKey(req, "discord_start"), 20, 10 * 60 * 1000);

  const url = new URL(req.url);
  const next = sanitizeNext(url.searchParams.get("next") ?? url.searchParams.get("returnTo"));
  const nonce = randomBytes(24).toString("base64url");
  const state = signToken(JSON.stringify({ n: nonce, exp: Date.now() + 5 * 60 * 1000, next }));

  const authorize = new URL("https://discord.com/oauth2/authorize");
  authorize.searchParams.set("client_id", clientId);
  authorize.searchParams.set("redirect_uri", discordRedirectUri(new URL(req.url).origin));
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("scope", "identify email");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("prompt", "consent");

  const response = new Response(null, {
    status: 302,
    headers: { ...corsHeaders(req), Location: authorize.toString() },
  });
  response.headers.append("Set-Cookie", stateCookie(nonce));
  return response;
});
