import { scrypt, randomBytes, timingSafeEqual, createHmac } from "crypto";
import { promisify } from "util";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { staffAccounts, staffSessions, permissionOverrides } from "@/db/schema";
import {
  ApiError,
  clientIp,
  isAllowedOrigin,
  newId,
} from "@/lib/http";
import {
  computeEffectivePermissions,
  isRank,
  OWNER_ONLY,
  READ_ONLY_IMPERSONATION_STRIPPED,
  type Rank,
} from "@/lib/permissions";

const scryptAsync = promisify(scrypt);

export const SESSION_COOKIE = "ph_session";
export const CSRF_COOKIE = "ph_csrf";

export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000; // 60 minutes
export const ABSOLUTE_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const IDLE_TIMEOUT_MS = 45 * 60 * 1000; // 45 minutes
export const CLIENT_WARNING_MS = 5 * 60 * 1000; // 5 minutes

function authSecret(): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === "production") {
      throw new ApiError("internal_error", "Server auth is not configured.");
    }
    return "development-only-insecure-auth-secret";
  }
  return secret;
}

/* ------------------------------ passwords ---------------------------- */

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hash] = parts;
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  const expected = Buffer.from(hash, "hex");
  if (expected.length !== derived.length) return false;
  return timingSafeEqual(derived, expected);
}

/* -------------------------------- tokens ----------------------------- */

export function signToken(payload: string): string {
  const sig = createHmac("sha256", authSecret()).update(payload).digest("base64url");
  return `${Buffer.from(payload).toString("base64url")}.${sig}`;
}

export function verifyToken(token: string): string | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  let payload: string;
  try {
    payload = Buffer.from(body, "base64url").toString("utf8");
  } catch {
    return null;
  }
  const expected = createHmac("sha256", authSecret()).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return payload;
}

export function createSessionToken(sessionId: string, tokenVersion: number): string {
  const exp = Date.now() + ACCESS_TOKEN_TTL_MS;
  return signToken(JSON.stringify({ sid: sessionId, tv: tokenVersion, exp }));
}

export function parseSessionToken(
  token: string,
): { sid: string; tv: number; exp: number } | null {
  const payload = verifyToken(token);
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload) as { sid: string; tv: number; exp: number };
    if (!parsed.sid || typeof parsed.exp !== "number") return null;
    if (parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

/* ------------------------------- cookies ----------------------------- */

function crossSite(): boolean {
  return process.env.COOKIE_SAMESITE === "none";
}

export function sessionCookie(token: string, maxAgeMs = ABSOLUTE_SESSION_TTL_MS): string {
  return buildCookie(SESSION_COOKIE, token, { httpOnly: true, maxAgeMs });
}

export function csrfCookie(token: string, maxAgeMs = ABSOLUTE_SESSION_TTL_MS): string {
  return buildCookie(CSRF_COOKIE, token, { httpOnly: false, maxAgeMs });
}

export function clearCookies(): string[] {
  return [
    buildCookie(SESSION_COOKIE, "", { httpOnly: true, maxAgeMs: 0 }),
    buildCookie(CSRF_COOKIE, "", { httpOnly: false, maxAgeMs: 0 }),
  ];
}

function buildCookie(
  name: string,
  value: string,
  opts: { httpOnly: boolean; maxAgeMs: number },
): string {
  const secure = process.env.NODE_ENV === "production" || crossSite();
  const sameSite = crossSite() ? "None" : "Lax";
  const parts = [
    `${name}=${value}`,
    "Path=/",
    `Max-Age=${Math.floor(opts.maxAgeMs / 1000)}`,
    `SameSite=${sameSite}`,
  ];
  if (opts.httpOnly) parts.push("HttpOnly");
  if (secure) parts.push("Secure");
  const domain = process.env.COOKIE_DOMAIN;
  if (domain) parts.push(`Domain=${domain}`);
  return parts.join("; ");
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

export function newCsrfToken(): string {
  return randomBytes(24).toString("base64url");
}

/* ---------------------------- session context ------------------------ */

export type Actor = {
  sessionId: string;
  account: typeof staffAccounts.$inferSelect;
  /** The real authenticated actor (never the impersonated user). */
  realAccount: typeof staffAccounts.$inferSelect;
  rank: Rank;
  permissions: Set<string>;
  impersonating: boolean;
  impersonationMode: "read_only" | "master" | null;
  session: typeof staffSessions.$inferSelect;
};

export async function loadOverrides(rank: string, staffId: string) {
  const rows = await db.select().from(permissionOverrides);
  return rows
    .filter(
      (r) =>
        (r.scope === "rank" && r.subject === rank) || (r.scope === "user" && r.subject === staffId),
    )
    .map((r) => ({
      scope: r.scope as "rank" | "user",
      permission: r.permission,
      effect: r.effect as "allow" | "deny",
    }));
}

export async function getActor(req: Request): Promise<Actor | null> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const parsed = parseSessionToken(token);
  if (!parsed) return null;

  const [session] = await db.select().from(staffSessions).where(eq(staffSessions.id, parsed.sid));
  if (!session || session.revokedAt) return null;

  const now = Date.now();
  if (session.absoluteExpiresAt.getTime() < now) return null;
  if (now - session.lastSeenAt.getTime() > IDLE_TIMEOUT_MS) return null;

  const [account] = await db
    .select()
    .from(staffAccounts)
    .where(and(eq(staffAccounts.id, session.staffId), isNull(staffAccounts.archivedAt)));
  if (!account) return null;
  if (account.tokenVersion !== session.tokenVersion) return null;
  if (account.tokenVersion !== parsed.tv) return null;
  if (account.status !== "active") return null;

  let effectiveAccount = account;
  let impersonating = false;
  const mode = (session.impersonationMode as "read_only" | "master" | null) ?? null;

  if (session.impersonatingId) {
    const [target] = await db
      .select()
      .from(staffAccounts)
      .where(eq(staffAccounts.id, session.impersonatingId));
    if (target) {
      effectiveAccount = target;
      impersonating = true;
    }
  }

  const rank = isRank(effectiveAccount.rank) ? effectiveAccount.rank : "junior_mod";
  const overrides = await loadOverrides(rank, effectiveAccount.id);
  const permissions = computeEffectivePermissions(rank, overrides);

  if (impersonating && mode === "read_only") {
    for (const p of READ_ONLY_IMPERSONATION_STRIPPED) permissions.delete(p);
  }
  if (impersonating) {
    for (const p of OWNER_ONLY) permissions.delete(p);
  }

  // Touch idle timer (best effort).
  await db
    .update(staffSessions)
    .set({ lastSeenAt: new Date() })
    .where(eq(staffSessions.id, session.id));

  return {
    sessionId: session.id,
    account: effectiveAccount,
    realAccount: account,
    rank,
    permissions,
    impersonating,
    impersonationMode: mode,
    session,
  };
}

export async function requireActor(req: Request): Promise<Actor> {
  const actor = await getActor(req);
  if (!actor) throw new ApiError("unauthorized", "Authentication required.");
  return actor;
}

export function requirePermission(actor: Actor, permission: string): void {
  if (actor.rank === "owner" && !actor.impersonating) return;
  if (!actor.permissions.has(permission)) {
    throw new ApiError("forbidden", `Missing required permission: ${permission}.`);
  }
}

export function assertMutationAllowed(req: Request, actor: Actor | null): void {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;

  const origin = req.headers.get("origin");
  if (origin && !isAllowedOrigin(origin) && !sameOrigin(req, origin)) {
    throw new ApiError("forbidden", "Origin is not allowed.");
  }

  const cookieToken = readCookie(req, CSRF_COOKIE);
  const headerToken = req.headers.get("x-csrf-token");
  if (cookieToken) {
    if (!headerToken || headerToken !== cookieToken) {
      throw new ApiError("forbidden", "Invalid or missing CSRF token.");
    }
  }

  if (actor?.impersonating && actor.impersonationMode !== "master") {
    throw new ApiError("forbidden", "Mutations are blocked during read-only impersonation.");
  }
}

function sameOrigin(req: Request, origin: string): boolean {
  try {
    return new URL(req.url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

/* --------------------------- session lifecycle ----------------------- */

export async function createSession(
  req: Request,
  account: typeof staffAccounts.$inferSelect,
  label?: string,
) {
  const id = newId("sess");
  const now = new Date();
  await db.insert(staffSessions).values({
    id,
    staffId: account.id,
    tokenVersion: account.tokenVersion,
    userAgent: req.headers.get("user-agent"),
    ip: clientIp(req),
    label: label ?? null,
    createdAt: now,
    lastSeenAt: now,
    absoluteExpiresAt: new Date(now.getTime() + ABSOLUTE_SESSION_TTL_MS),
  });
  const token = createSessionToken(id, account.tokenVersion);
  const csrf = newCsrfToken();
  return { sessionId: id, token, csrf, absoluteExpiresAt: new Date(now.getTime() + ABSOLUTE_SESSION_TTL_MS) };
}

export function sessionTimings(session: typeof staffSessions.$inferSelect) {
  const idleExpiresAt = new Date(session.lastSeenAt.getTime() + IDLE_TIMEOUT_MS);
  return {
    absoluteExpiresAt: session.absoluteExpiresAt.toISOString(),
    idleExpiresAt: idleExpiresAt.toISOString(),
    accessTokenTtlMs: ACCESS_TOKEN_TTL_MS,
    idleTimeoutMs: IDLE_TIMEOUT_MS,
    warningMs: CLIENT_WARNING_MS,
  };
}

/** Public shape of a staff account; strips secrets and (optionally) private fields. */
export function publicStaff(
  account: typeof staffAccounts.$inferSelect,
  opts: { includePrivate?: boolean; includeContact?: boolean } = {},
) {
  const base = {
    id: account.id,
    staffCode: account.staffCode,
    username: account.username,
    displayName: account.displayName,
    rank: account.rank,
    status: account.status,
    standing: account.standing,
    avatarUrl: account.avatarUrl,
    bannerUrl: account.bannerUrl,
    pronouns: account.pronouns,
    bio: account.bio,
    timezone: account.timezone,
    birthday: account.birthday,
    joinedAt: account.joinedAt,
    lastActiveAt: account.lastActiveAt,
    archivedAt: account.archivedAt,
  };
  return {
    ...base,
    ...(opts.includeContact ? { email: account.email, discordUsername: account.discordUsername } : {}),
    ...(opts.includePrivate
      ? {
          discordId: account.discordId,
          standingReason: account.standingReason,
          mustChangePassword: account.mustChangePassword,
          statusSince: account.statusSince,
          tokenVersion: account.tokenVersion,
          settings: account.settings,
        }
      : {}),
  };
}
