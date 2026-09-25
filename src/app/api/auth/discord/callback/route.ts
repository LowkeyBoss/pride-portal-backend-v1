import { eq } from "drizzle-orm";
import { db } from "@/db";
import { loginEvents, staffAccounts } from "@/db/schema";
import { ApiError, clientIp, newId } from "@/lib/http";
import { route } from "@/lib/route";
import { createSession, csrfCookie, sessionCookie, verifyToken } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function frontendBase(): string {
  return (process.env.FRONTEND_ORIGIN ?? "http://localhost:3000").split(",")[0].trim();
}

function redirect(to: string, cookies: string[] = []) {
  const headers = new Headers({ Location: to });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 302, headers });
}

export const GET = route(async (req: Request) => {
  const clientId = process.env.DISCORD_CLIENT_ID;
  const clientSecret = process.env.DISCORD_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new ApiError("not_implemented", "Discord OAuth is not configured.");

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return redirect(`${frontendBase()}/login?error=discord_state`);

  const payload = state ? verifyToken(state) : null;
  if (!payload) return redirect(`${frontendBase()}/login?error=discord_state`);
  const parsed = JSON.parse(payload) as { exp: number; returnTo?: string };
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
      redirect_uri:
        process.env.DISCORD_REDIRECT_URI ?? `${new URL(req.url).origin}/api/auth/discord/callback`,
    }),
  });
  if (!tokenRes.ok) return redirect(`${frontendBase()}/login?error=discord_exchange`);
  const tokens = (await tokenRes.json()) as { access_token?: string };
  if (!tokens.access_token) return redirect(`${frontendBase()}/login?error=discord_exchange`);

  const meRes = await fetch("https://discord.com/api/users/@me", {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  if (!meRes.ok) return redirect(`${frontendBase()}/login?error=discord_profile`);
  const me = (await meRes.json()) as { id: string; username: string };

  const [account] = await db
    .select()
    .from(staffAccounts)
    .where(eq(staffAccounts.discordId, me.id));

  if (!account || account.archivedAt || account.status !== "active") {
    await db.insert(loginEvents).values({
      id: newId("login"),
      identifier: `discord:${me.id}`,
      success: false,
      reason: account ? "inactive_account" : "unlinked_discord",
      ip: clientIp(req),
      userAgent: req.headers.get("user-agent"),
      method: "discord",
    });
    return redirect(`${frontendBase()}/login?error=discord_not_linked`);
  }

  const session = await createSession(req, account, "discord");
  await db.insert(loginEvents).values({
    id: newId("login"),
    staffId: account.id,
    identifier: `discord:${me.id}`,
    success: true,
    ip: clientIp(req),
    userAgent: req.headers.get("user-agent"),
    method: "discord",
  });
  await audit({ req, actorId: account.id, action: "auth.login_discord", severity: "moderate" });

  return redirect(`${frontendBase()}${returnTo}`, [
    sessionCookie(session.token),
    csrfCookie(session.csrf),
  ]);
});
