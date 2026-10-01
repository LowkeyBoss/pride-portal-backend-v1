import { scrypt, randomBytes, timingSafeEqual, createHmac } from "crypto";
import { promisify } from "util";
import {
  findById,
  findMany,
  insertDoc,
  updateById,
  type PermissionOverrideDoc,
  type StaffAccount,
  type StaffAccountDoc,
  type StaffSession,
  type StaffSessionDoc,
} from "@/db";
import { ApiError, clientIp, newId } from "@/lib/http";
import { isAllowedOrigin } from "@/lib/cors";
import { authSecret, cookieDomain, cookieSameSiteNone } from "@/lib/env";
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

/* ------------------------------ passwords ---------------------------- */

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

/**
 * Precomputed scrypt hash of a random, discarded password. Verifying against
 * it costs exactly as much as verifying a real account's hash, so the login
 * route can spend equal CPU time for unknown usernames — closing the
 * response-timing side channel that would otherwise leak which usernames
 * exist. It can never authenticate anyone: the plaintext was random, is
 * unknown, and the comparison result is always discarded.
 */
const DUMMY_PASSWORD_HASH =
  "scrypt$c59ba15b963a0150e05856c2c5e29346$32de1a171408f02652e0c72800f106b4d02713990cdc3c174a3adbb01dcadf59d371a3386ba2749a97f91c6ea7eb7182e579ad6c57a0e22888e4ec3604f791f5";

/** Burn one scrypt verification to keep unknown-user logins timing-uniform. */
export async function equalizeLoginTiming(password: string): Promise<void> {
  await verifyPassword(password, DUMMY_PASSWORD_HASH);
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hash] = parts;
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  let expected: Buffer;
  try {
    expected = Buffer.from(hash, "hex");
  } catch {
    return false;
  }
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

/* --------------------------- credential reading ---------------------- */

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

function readBearer(req: Request): string | null {
  const header = req.headers.get("authorization");
  if (!header) return null;
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token) return null;
  return token;
}

/**
 * Session credential: HttpOnly cookie first (browsers), then `Authorization:
 * Bearer` (native apps, scripts, and non-browser clients). Both carry the
 * same server-validated session token.
 */
export function readSessionCredential(req: Request): { token: string; via: "cookie" | "bearer" } | null {
  const cookie = readCookie(req, SESSION_COOKIE);
  if (cookie) return { token: cookie, via: "cookie" };
  const bearer = readBearer(req);
  if (bearer) return { token: bearer, via: "bearer" };
  return null;
}

export function readCsrfCookie(req: Request): string | null {
  return readCookie(req, CSRF_COOKIE);
}

/* ------------------------------- cookies ----------------------------- */

/**
 * `maxAgeMs` is the cookie lifetime. `null` issues a browser-SESSION cookie (no
 * Max-Age) — used when the user signed in without "remember me". The server
 * side limits (absolute + idle expiry) apply either way.
 */
export function sessionCookie(
  token: string,
  maxAgeMs: number | null = ABSOLUTE_SESSION_TTL_MS,
): string {
  return buildCookie(SESSION_COOKIE, token, { httpOnly: true, maxAgeMs });
}

export function csrfCookie(
  token: string,
  maxAgeMs: number | null = ABSOLUTE_SESSION_TTL_MS,
): string {
  return buildCookie(CSRF_COOKIE, token, { httpOnly: false, maxAgeMs });
}

/** Cookie lifetime for a session: persistent -> remaining lifetime, otherwise a session cookie. */
export function cookieLifetimeMs(
  session: { persistent?: boolean; absoluteExpiresAt: Date | string },
  now: number = Date.now(),
): number | null {
  if (session.persistent === false) return null;
  return Math.max(new Date(session.absoluteExpiresAt).getTime() - now, 0);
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
  opts: { httpOnly: boolean; maxAgeMs: number | null },
): string {
  const crossSite = cookieSameSiteNone();
  const secure = process.env.NODE_ENV === "production" || crossSite;
  const sameSite = crossSite ? "None" : "Lax";
  const parts = [`${name}=${value}`, "Path=/"];
  if (opts.maxAgeMs !== null) parts.push(`Max-Age=${Math.floor(opts.maxAgeMs / 1000)}`);
  parts.push(`SameSite=${sameSite}`);
  if (opts.httpOnly) parts.push("HttpOnly");
  if (secure) parts.push("Secure");
  const domain = cookieDomain();
  if (domain) parts.push(`Domain=${domain}`);
  return parts.join("; ");
}

export function newCsrfToken(): string {
  return randomBytes(24).toString("base64url");
}

/* ---------------------------- session context ------------------------ */

export type Actor = {
  sessionId: string;
  credential: "cookie" | "bearer";
  account: StaffAccount;
  /** The real authenticated actor (never the impersonated user). */
  realAccount: StaffAccount;
  rank: Rank;
  permissions: Set<string>;
  impersonating: boolean;
  impersonationMode: "read_only" | "master" | null;
  session: StaffSession;
};

export async function loadOverrides(rank: string, staffId: string) {
  const rows = await findMany<PermissionOverrideDoc>("permissionOverrides", {
    $or: [
      { scope: "rank", subject: rank },
      { scope: "user", subject: staffId },
    ],
  });
  return rows.map((r) => ({
    scope: r.scope as "rank" | "user",
    permission: r.permission,
    effect: r.effect as "allow" | "deny",
  }));
}

export async function getActor(req: Request): Promise<Actor | null> {
  const credential = readSessionCredential(req);
  if (!credential) return null;
  const parsed = parseSessionToken(credential.token);
  if (!parsed) return null;

  const session = await findById<StaffSessionDoc>("staffSessions", parsed.sid);
  if (!session || session.revokedAt) return null;

  const now = Date.now();
  if (new Date(session.absoluteExpiresAt).getTime() < now) return null;
  if (now - new Date(session.lastSeenAt).getTime() > IDLE_TIMEOUT_MS) return null;

  const account = await findById<StaffAccountDoc>("staffAccounts", session.staffId);
  if (!account || account.archivedAt) return null;
  if (account.tokenVersion !== session.tokenVersion) return null;
  if (account.tokenVersion !== parsed.tv) return null;
  if (account.status !== "active") return null;

  let effectiveAccount = account;
  let impersonating = false;
  const mode = (session.impersonationMode as "read_only" | "master" | null) ?? null;

  if (session.impersonatingId) {
    const target = await findById<StaffAccountDoc>("staffAccounts", session.impersonatingId);
    // A target that was archived or suspended AFTER impersonation began is no
    // longer impersonatable: fall back to the real (lower-trust) identity.
    if (target && !target.archivedAt && target.status === "active") {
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

  // Touch the idle timer. A failure must not log anyone out, but it is never
  // silent: the session would otherwise expire early for no visible reason.
  try {
    await updateById("staffSessions", session.id, { lastSeenAt: new Date() });
  } catch (err) {
    console.warn(
      JSON.stringify({
        level: "warn",
        category: "session_touch_failed",
        timestamp: new Date().toISOString(),
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  return {
    sessionId: session.id,
    credential: credential.via,
    account: effectiveAccount,
    realAccount: account,
    rank,
    permissions,
    impersonating,
    impersonationMode: mode,
    session,
  };
}

export async function requireActor(
  req: Request,
  opts: { allowPasswordChangePending?: boolean } = {},
): Promise<Actor> {
  const actor = await getActor(req);
  if (!actor) throw new ApiError("unauthorized", "Authentication required.");
  // Backend-authoritative `mustChangePassword`: an account holding a temporary
  // password (new staff, or the seeded owner) can do nothing except change it,
  // renew its session, read its own session, or log out. The frontend is not
  // trusted to enforce this. The flag belongs to the REAL authenticated
  // account, never to an impersonated one.
  if (actor.realAccount.mustChangePassword && !opts.allowPasswordChangePending) {
    throw new ApiError(
      "password_change_required",
      "You must change your temporary password before using the portal.",
    );
  }
  return actor;
}

export function requirePermission(actor: Actor, permission: string): void {
  if (actor.rank === "owner" && !actor.impersonating) return;
  if (!actor.permissions.has(permission)) {
    throw new ApiError("forbidden", `Missing required permission: ${permission}.`);
  }
}

/**
 * Reject cross-origin requests the deployment does not trust. Requests with no
 * Origin header (server-to-server, curl, server-side fetches) pass; requests
 * carrying one must match the configured allow-list or the API's own origin.
 * Use this for state-changing endpoints that intentionally skip the CSRF
 * token (e.g. logout, login): it preserves CSRF protection for browsers,
 * which always attach Origin to cross-site POSTs.
 */
export function assertOriginAllowed(req: Request): void {
  const origin = req.headers.get("origin");
  if (origin && !isAllowedOrigin(origin) && !sameOrigin(req, origin)) {
    throw new ApiError("forbidden", "Origin is not allowed.");
  }
}

export function assertMutationAllowed(
  req: Request,
  actor: Actor | null,
  opts: { skipCsrf?: boolean } = {},
): void {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;

  assertOriginAllowed(req);

  // Cookie-authenticated browsers must present the double-submit CSRF token.
  // Bearer-authenticated (non-browser) clients have no ambient credentials, so
  // there is nothing for a cross-site request to ride on — no CSRF token needed.
  // Login skips CSRF: it establishes the session, and stale cookies must never
  // lock a user out of re-authenticating.
  const viaCookie = readCookie(req, SESSION_COOKIE) != null || actor?.credential === "cookie";
  if (!opts.skipCsrf && (viaCookie || readCsrfCookie(req))) {
    const cookieToken = readCsrfCookie(req);
    const headerToken = req.headers.get("x-csrf-token");
    if (!cookieToken || !headerToken || headerToken !== cookieToken) {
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
  account: StaffAccount,
  label?: string,
  opts: { persistent?: boolean } = {},
) {
  const persistent = opts.persistent !== false;
  const id = newId("sess");
  const now = new Date();
  await insertDoc("staffSessions", {
    _id: id,
    staffId: account.id,
    tokenVersion: account.tokenVersion,
    userAgent: req.headers.get("user-agent"),
    ip: clientIp(req),
    label: label ?? null,
    trusted: false,
    createdAt: now,
    lastSeenAt: now,
    absoluteExpiresAt: new Date(now.getTime() + ABSOLUTE_SESSION_TTL_MS),
    revokedAt: null,
    impersonatingId: null,
    impersonationMode: null,
    impersonationStartedAt: null,
    persistent,
  });
  const token = createSessionToken(id, account.tokenVersion);
  const csrf = newCsrfToken();
  return {
    sessionId: id,
    token,
    csrf,
    persistent,
    absoluteExpiresAt: new Date(now.getTime() + ABSOLUTE_SESSION_TTL_MS),
  };
}

export function sessionTimings(session: StaffSession) {
  const idleExpiresAt = new Date(new Date(session.lastSeenAt).getTime() + IDLE_TIMEOUT_MS);
  return {
    absoluteExpiresAt: new Date(session.absoluteExpiresAt).toISOString(),
    idleExpiresAt: idleExpiresAt.toISOString(),
    accessTokenTtlMs: ACCESS_TOKEN_TTL_MS,
    idleTimeoutMs: IDLE_TIMEOUT_MS,
    warningMs: CLIENT_WARNING_MS,
  };
}

/** Public shape of a staff account; strips secrets and (optionally) private fields. */
export function publicStaff(
  account: StaffAccount,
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
          settings: account.settings,
        }
      : {}),
  };
}

