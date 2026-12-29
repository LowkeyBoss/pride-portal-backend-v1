import { timingSafeEqual } from "node:crypto";
import { findMany, insertDoc, updateById, type LoginEventDoc, type StaffAccountDoc } from "@/db";
import { ApiError, clientIp, newId } from "@/lib/http";
import { route } from "@/lib/route";
import { createSession, csrfCookie, isStaffIdentity, sessionCookie, verifyToken } from "@/lib/auth";
import { cookieDomain, discordClientId, discordClientSecret, discordRedirectUri, frontendBaseUrl } from "@/lib/env";
import { parseDiscordProfile, parseDiscordTokenResponse } from "@/lib/discord";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATE_COOKIE = "ph_discord_state";

function frontendBase(): string {
  const base = frontendBaseUrl();
  if (!base) throw new ApiError("service_unavailable", "The frontend origin is not configured.");
  return base;
}

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=") || null;
  }
  return null;
}

function stateCookie(value = ""): string {
  const production = process.env.NODE_ENV === "production";
  const parts = [
    `${STATE_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${value ? 300 : 0}`,
    `SameSite=${production ? "None" : "Lax"}`,
  ];
  if (production) parts.push("Secure");
  const domain = cookieDomain();
  if (domain) parts.push(`Domain=${domain}`);
  return parts.join("; ");
}

function redirect(to: string, cookies: string[] = []) {
  const headers = new Headers({ Location: to, "Cache-Control": "no-store" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

function loginRedirect(param: "error" | "reason", value: string) {
  const url = new URL(frontendBase());
  url.searchParams.set(param, value);
  return redirect(url.toString(), [stateCookie()]);
}

function sameNonce(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function safeNext(raw: string | undefined): string {
  const fallback = "/dashboard";
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return fallback;
  try {
    const base = new URL(frontendBase());
    const resolved = new URL(raw, base);
    return resolved.origin === base.origin
      ? `${resolved.pathname}${resolved.search}${resolved.hash}`
      : fallback;
  } catch {
    return fallback;
  }
}

export const GET = route(async (req: Request) => {
  const clientId = discordClientId();
  const clientSecret = discordClientSecret();
  if (!clientId || !clientSecret) throw new ApiError("service_unavailable", "Discord OAuth is not configured.");

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return loginRedirect("error", "discord_state");
  const payload = verifyToken(state);
  if (!payload) return loginRedirect("error", "discord_state");
  let parsed: { n?: string; exp?: number; next?: string; returnTo?: string };
  try {
    parsed = JSON.parse(payload) as typeof parsed;
  } catch {
    return loginRedirect("error", "discord_state");
  }
  const cookieNonce = readCookie(req, STATE_COOKIE);
  if (!cookieNonce || !parsed.n || !sameNonce(cookieNonce, parsed.n)) {
    return loginRedirect("error", "discord_state");
  }
  if (typeof parsed.exp !== "number" || parsed.exp < Date.now()) {
    return loginRedirect("reason", "expired");
  }
  const next = safeNext(parsed.next ?? parsed.returnTo);

  let tokenRes: Response;
  try {
    tokenRes = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "authorization_code",
        code,
        redirect_uri: discordRedirectUri(new URL(req.url).origin),
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return loginRedirect("error", "discord_exchange");
  }
  if (!tokenRes.ok) return loginRedirect("error", "discord_exchange");
  const tokens = parseDiscordTokenResponse(await tokenRes.json().catch(() => null));
  if (!tokens) return loginRedirect("error", "discord_exchange");

  let meRes: Response;
  try {
    meRes = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    return loginRedirect("error", "discord_profile");
  }
  if (!meRes.ok) return loginRedirect("error", "discord_profile");
  const me = parseDiscordProfile(await meRes.json().catch(() => null));
  if (!me) return loginRedirect("error", "discord_profile");

  const matches = await findMany<StaffAccountDoc>("staffAccounts", { discordId: me.id });
  const account = matches[0] ?? null;
  if (!isStaffIdentity(account)) {
    await insertDoc<LoginEventDoc>("loginEvents", {
      _id: newId("login"),
      staffId: account?.id ?? null,
      identifier: `discord:${me.id}`,
      success: false,
      reason: !account ? "unlinked_discord" : account.archivedAt ? "archived_account" : "invalid_staff_identity",
      ip: clientIp(req),
      userAgent: req.headers.get("user-agent"),
      method: "discord",
      sessionId: null,
      createdAt: new Date(),
    });
    return loginRedirect("error", "discord_not_linked");
  }
  if (account.status !== "active") {
    const reason = account.status === "terminated" ? "account_terminated" : "account_disabled";
    await insertDoc<LoginEventDoc>("loginEvents", {
      _id: newId("login"),
      staffId: account.id,
      identifier: `discord:${me.id}`,
      success: false,
      reason,
      ip: clientIp(req),
      userAgent: req.headers.get("user-agent"),
      method: "discord",
      sessionId: null,
      createdAt: new Date(),
    });
    return loginRedirect("reason", reason);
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
    sessionId: session.sessionId,
    createdAt: new Date(),
  });
  await updateById("staffAccounts", account.id, { lastActiveAt: new Date(), lastLoginAt: new Date() });
  await audit({ req, actorId: account.id, action: "auth.login_discord", severity: "moderate" });

  const destination = new URL(next, frontendBase()).toString();
  return redirect(destination, [stateCookie(), sessionCookie(session.token), csrfCookie(session.csrf)]);
});
