import { findMany, insertDoc, updateById, type LoginEventDoc, type StaffAccountDoc } from "@/db";
import { ApiError, clientIp, newId } from "@/lib/http";
import { route } from "@/lib/route";
import { createSession, csrfCookie, sessionCookie, verifyToken } from "@/lib/auth";
import { discordClientId, discordClientSecret, discordRedirectUri, frontendBaseUrl } from "@/lib/env";
import { parseDiscordProfile, parseDiscordTokenResponse } from "@/lib/discord";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function frontendBase(): string {
  const base = frontendBaseUrl();
  if (!base) {
    // Misconfigured backend: refusing to guess where to send the user.
    throw new ApiError("service_unavailable", "The frontend origin is not configured.");
  }
  return base;
}

function redirect(to: string, cookies: string[] = []) {
  const headers = new Headers({ Location: to });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 302, headers });
}

export const GET = route(async (req: Request) => {
  const clientId = discordClientId();
  const clientSecret = discordClientSecret();
  if (!clientId || !clientSecret) throw new ApiError("not_implemented", "Discord OAuth is not configured.");

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return redirect(`${frontendBase()}/login?error=discord_state`);

  const payload = state ? verifyToken(state) : null;
  if (!payload) return redirect(`${frontendBase()}/login?error=discord_state`);
  let parsed: { exp: number; returnTo?: string };
  try {
    parsed = JSON.parse(payload) as { exp: number; returnTo?: string };
  } catch {
    return redirect(`${frontendBase()}/login?error=discord_state`);
  }
  if (parsed.exp < Date.now()) return redirect(`${frontendBase()}/login?error=discord_state_expired`);
  const returnTo =
    parsed.returnTo && parsed.returnTo.startsWith("/") && !parsed.returnTo.startsWith("//")
      ? parsed.returnTo
      : "/";

  const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "authorization_code",
      code,
      redirect_uri: discordRedirectUri(new URL(req.url).origin),
    }),
  });
  if (!tokenRes.ok) return redirect(`${frontendBase()}/login?error=discord_exchange`);
  // The exchange response is third-party input: a 200 can still carry an
  // unexpected body, and .json() throws on non-JSON (which would surface as a
  // 500 instead of a login error). Validate the shape before trusting it.
  const tokens = parseDiscordTokenResponse(await tokenRes.json().catch(() => null));
  if (!tokens) return redirect(`${frontendBase()}/login?error=discord_exchange`);

  const meRes = await fetch("https://discord.com/api/users/@me", {
    headers: { Authorization: `Bearer ${tokens.accessToken}` },
  });
  if (!meRes.ok) return redirect(`${frontendBase()}/login?error=discord_profile`);
  // Must be a genuine Discord profile (real snowflake id) before it is used
  // in a database query or written to login events.
  const me = parseDiscordProfile(await meRes.json().catch(() => null));
  if (!me) return redirect(`${frontendBase()}/login?error=discord_profile`);

  const matches = await findMany<StaffAccountDoc>("staffAccounts", { discordId: me.id });
  const account = matches[0] ?? null;

  if (!account || account.archivedAt || account.status !== "active") {
    await insertDoc<LoginEventDoc>("loginEvents", {
      _id: newId("login"),
      staffId: account?.id ?? null,
      identifier: `discord:${me.id}`,
      success: false,
      reason: account ? "inactive_account" : "unlinked_discord",
      ip: clientIp(req),
      userAgent: req.headers.get("user-agent"),
      method: "discord",
      createdAt: new Date(),
    });
    return redirect(`${frontendBase()}/login?error=discord_not_linked`);
  }

  const session = await createSession(req, account, "discord");
  await insertDoc<LoginEventDoc>("loginEvents", {
    _id: newId("login"),
    staffId: account.id,
    identifier: `discord:${me.id}`,
    success: true,
    reason: null,
    ip: clientIp(req),
    userAgent: req.headers.get("user-agent"),
    method: "discord",
    createdAt: new Date(),
  });
  await updateById("staffAccounts", account.id, { lastActiveAt: new Date() });
  await audit({ req, actorId: account.id, action: "auth.login_discord", severity: "moderate" });

  return redirect(`${frontendBase()}${returnTo}`, [
    sessionCookie(session.token),
    csrfCookie(session.csrf),
  ]);
});
