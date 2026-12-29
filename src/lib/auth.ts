import { canonicalDate } from "@/lib/dates";
import { canActOn, TERMINATION, permissionGroup } from "@/lib/permissions";
import { randomBytes, timingSafeEqual, createHmac } from "crypto";
import { hashPassword, verifyPassword } from "./password-hasher.js";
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

export { hashPassword, verifyPassword };

export const SESSION_COOKIE = "ph_session";
export const CSRF_COOKIE = "ph_csrf";

export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000; // 60 minutes
export const ABSOLUTE_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const IDLE_TIMEOUT_MS = 45 * 60 * 1000; // 45 minutes
export const CLIENT_WARNING_MS = 5 * 60 * 1000; // 5 minutes

/* ------------------------------ passwords ---------------------------- */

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

/** Passwords are opaque: never normalize them with the trimmed text helper. */
export function passwordInput(body: Record<string, unknown>, key: string, alias?: string): string {
  const value = body[key] ?? (alias ? body[alias] : undefined);
  if (typeof value !== "string" || !value.length || value.length > 200) {
    throw new ApiError("bad_request", `\`${key}\` must be a non-empty string of at most 200 characters.`);
  }
  return value;
}

export function newPasswordInput(body: Record<string, unknown>, key: string, alias?: string): string {
  const value = passwordInput(body, key, alias);
  if (value.trim().length < 10 || !/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    throw new ApiError("bad_request", `\`${key}\` must be at least 10 characters and include letters and numbers.`);
  }
  return value;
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
  tokenExpiresAt?: Date;
  account: StaffAccount;
  /** The real authenticated actor (never the impersonated user). */
  realAccount: StaffAccount;
  rank: Rank;
  permissions: Set<string>;
  impersonating: boolean;
  impersonationMode: "read_only" | "master" | null;
  /** Session still references a target that is no longer safe/eligible. */
  invalidImpersonation: boolean;
  session: StaffSession;
};

export async function loadOverrides(rank: string, staffId: string) {
  const rows = await findMany<PermissionOverrideDoc>("permissionOverrides", {
    $or: [
      { scope: "rank", subject: rank },
      { scope: "user", subject: staffId },
    ],
  });
  // Never grandfather a pre-policy termination grant.
  return rows.filter(r => r.permission !== TERMINATION || r.effect === "deny" || !!r.permissionGrantedAt).map((r) => ({
    scope: r.scope as "rank" | "user",
    permission: r.permission,
    effect: r.effect as "allow" | "deny",
  }));
}

/** No fallback rank or inferred password state for an incomplete staff record.
 * Account status is checked separately to retain disabled/terminated responses. */
export function isStaffIdentity(account: StaffAccount | null): account is StaffAccount & { rank: Rank } {
  return !!account && !account.archivedAt && isRank(account.rank) &&
    typeof account.id === "string" && account.id.length > 0 &&
    typeof account.mustChangePassword === "boolean" && Number.isSafeInteger(account.tokenVersion);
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
  if (!isStaffIdentity(account)) return null;
  if (account.status !== "active") {
    if (account.status === "terminated") {
      throw new ApiError("account_terminated", "This account is terminated.", {
        reason: null,
        since: account.statusSince ? safeIso(account.statusSince) : null,
      });
    }
    throw new ApiError("account_disabled", "This account is disabled.", {
      reason: null,
      since: account.statusSince ? safeIso(account.statusSince) : null,
    });
  }
  if (account.tokenVersion !== session.tokenVersion || account.tokenVersion !== parsed.tv) {
    throw new ApiError("token_version", "This session is no longer valid.");
  }

  let effectiveAccount = account;
  let impersonating = false;
  let invalidImpersonation = false;
  const mode = (session.impersonationMode as "read_only" | "master" | null) ?? null;

  if (session.impersonatingId) {
    const target = await findById<StaffAccountDoc>("staffAccounts", session.impersonatingId);
    // Do not silently restore the real actor's full permissions when a target
    // becomes ineligible: expose invalidImpersonation and fail closed.
    if (isStaffIdentity(target) && target.status === "active" && canActOn(account.rank, target.rank)) {
      effectiveAccount = target;
      impersonating = true;
    } else {
      invalidImpersonation = true;
    }
  }

  const rank = effectiveAccount.rank;
  // A first-login session has no portal permissions, even on the session probe.
  let permissions = new Set<string>();
  if (!account.mustChangePassword && !invalidImpersonation) {
    permissions = computeEffectivePermissions(rank, await loadOverrides(rank, effectiveAccount.id));
  }

  if (impersonating && mode === "read_only" && !account.mustChangePassword) {
    const realRank = account.rank;
    const realOverrides = await loadOverrides(realRank, account.id);
    const realPermissions = computeEffectivePermissions(realRank, realOverrides);
    permissions = new Set([...permissions].filter((permission) =>
      permission.startsWith("view:") && realPermissions.has(permission),
    ));
    for (const p of READ_ONLY_IMPERSONATION_STRIPPED) for (const alias of permissionGroup(p)) permissions.delete(alias);
    if (realRank !== "owner") for (const key of permissionGroup("view:sensitive_info")) permissions.delete(key);
  }
  if (impersonating) {
    permissions.delete(TERMINATION);
    for (const p of OWNER_ONLY) permissions.delete(p);
  }

  // Touch the idle timer. A failure must not log anyone out, but it is never
  // silent: the session would otherwise expire early for no visible reason.
  let effectiveSession = session;
  try {
    const lastSeenAt = new Date();
    await updateById("staffSessions", session.id, { lastSeenAt });
    effectiveSession = { ...session, lastSeenAt };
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
    tokenExpiresAt: new Date(parsed.exp),
    account: effectiveAccount,
    realAccount: account,
    rank,
    permissions,
    impersonating,
    impersonationMode: mode,
    invalidImpersonation,
    session: effectiveSession,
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
  if (actor.rank === "owner" && !actor.impersonating && !actor.invalidImpersonation) return;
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
  // The audited frontend currently cannot read a host-only cookie on the API
  // origin, so it omits X-CSRF-Token cross-site. In that case, require BOTH an
  // allow-listed Origin and the frontend's non-simple X-Requested-With header;
  // browsers must preflight that header and a hostile origin cannot pass CORS.
  // If a token header is present, it must always match (no fallback on mismatch).
  // Login skips CSRF because stale cookies must not lock a user out.
  const viaCookie = readCookie(req, SESSION_COOKIE) != null || actor?.credential === "cookie";
  if (!opts.skipCsrf && (viaCookie || readCsrfCookie(req))) {
    const cookieToken = readCsrfCookie(req);
    const headerToken = req.headers.get("x-csrf-token");
    const validDoubleSubmit = Boolean(cookieToken && headerToken && headerToken === cookieToken);
    const origin = req.headers.get("origin");
    const validPreflightedClient =
      !headerToken &&
      req.headers.get("x-requested-with") === "XMLHttpRequest" &&
      Boolean(origin && isAllowedOrigin(origin));
    if (!validDoubleSubmit && !validPreflightedClient) {
      throw new ApiError("forbidden", "Invalid or missing CSRF token.");
    }
  }

  if (actor?.impersonating && actor.impersonationMode !== "master") {
    throw new ApiError("impersonation_read_only", "Mutations are blocked during read-only impersonation.");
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

/**
 * Contract-complete, password-free staff profile. The FE DTO requires keys to
 * exist even when a value is not known; private contact fields are represented
 * by an empty string/null unless the viewer is allowed to see them.
 */
export function fullStaff(
  account: StaffAccount,
  opts: { includePrivate?: boolean; includeContact?: boolean } = {},
) {
  if (!isRank(account.rank)) throw new ApiError("internal_error", "Staff account has an invalid rank.");
  const role = account.rank;
  const standing = normalizeStanding(account.standing);
  const profileStatus = normalizeStaffStatus(account);
  const accountStatus = normalizeAccountStatus(account.status);
  const raw = account as StaffAccount & {
    birthYear?: number | null;
    birthdayVisible?: boolean;
    staffSince?: string | null;
    standingScore?: number | null;
    standingHistory?: { date: Date | string; score: number }[];
    statusReason?: string | null;
    statistics?: import("@/db/collections").StaffStatistics;
    trainingProgress?: number;
    mentorId?: string | null;
  };
  const statistics = normalizeStatistics(raw.statistics);
  const staffSince = canonicalDate(raw.staffSince) ?? canonicalDate(account.joinedAt) ?? "";
  const standingHistory = Array.isArray(raw.standingHistory)
    ? raw.standingHistory.flatMap((entry) => {
        const date = new Date(entry.date);
        return Number.isFinite(entry.score) && !Number.isNaN(date.getTime())
          ? [{ date: date.toISOString(), score: entry.score }]
          : [];
      })
    : [];
  const createdAt = safeIso(account.createdAt);
  const updatedAt = safeIso(account.updatedAt);
  const birthday = canonicalDate(account.birthday) ?? "";
  const email = opts.includeContact ? account.email ?? "" : "";
  const discordId = opts.includePrivate ? account.discordId : null;
  const discordUsername = opts.includeContact ? account.discordUsername : null;

  return {
    id: account.id,
    modId: account.staffCode,
    discordId,
    discordUsername,
    username: account.username,
    displayName: account.displayName,
    email,
    avatar: account.avatarUrl,
    banner: account.bannerUrl,
    pronouns: account.pronouns ?? "",
    role,
    status: profileStatus,
    staffSince,
    birthday,
    birthYear: birthday ? Number(birthday.slice(-4)) : null,
    birthdayVisible: raw.birthdayVisible ?? false,
    timezone: account.timezone ?? "UTC",
    bio: account.bio ?? "",
    standing,
    standingScore: Number.isFinite(raw.standingScore) ? raw.standingScore! : null,
    standingHistory,
    statistics,
    // Derived live by staffProfiles() from persisted progress rows; the
    // fallback for callers that bypass it is a neutral 0-100 number.
    trainingProgress: typeof raw.trainingProgress === "number" && Number.isFinite(raw.trainingProgress) ? raw.trainingProgress : 0,
    account: {
      status: accountStatus,
      statusReason: opts.includePrivate ? raw.statusReason ?? null : null,
      statusSince: account.statusSince ? safeIso(account.statusSince) : null,
      tokenVersion: account.tokenVersion,
      mustChangePassword: account.mustChangePassword,
    },
    createdAt,
    updatedAt,
    // Compatibility metadata consumed by existing clients and internal tools.
    staffCode: account.staffCode,
    rank: role,
    accountStatus,
    avatarUrl: account.avatarUrl,
    bannerUrl: account.bannerUrl,
    joinedAt: staffSince,
    lastActiveAt: account.lastActiveAt ? safeIso(account.lastActiveAt) : null,
    archivedAt: account.archivedAt ? safeIso(account.archivedAt) : null,
    standingReason: opts.includePrivate ? account.standingReason : null,
    mustChangePassword: account.mustChangePassword,
    statusSince: account.statusSince ? safeIso(account.statusSince) : null,
    settings: opts.includePrivate ? account.settings : undefined,
    mentorId: raw.mentorId ?? null,
  };
}

function normalizeAccountStatus(status: string): "active" | "disabled" | "terminated" {
  if (status === "terminated") return "terminated";
  if (status === "active") return "active";
  return "disabled";
}

function normalizeStaffStatus(account: StaffAccount & { staffStatus?: string }): "active" | "away" | "on_leave" | "inactive" {
  const value = account.staffStatus;
  if (value === "away" || value === "on_leave" || value === "inactive") return value;
  return account.status === "active" ? "active" : "inactive";
}

function normalizeStanding(value: string): "outstanding" | "good" | "satisfactory" | "needs_improvement" | "probation" | "unsatisfactory" | null {
  if (value === "outstanding" || value === "good" || value === "satisfactory" || value === "needs_improvement" || value === "probation" || value === "unsatisfactory") return value;
  if (value === "monitoring") return "needs_improvement";
  if (value === "final") return "unsatisfactory";
  return null;
}

function normalizeStatistics(
  value: unknown,
): import("@/db/collections").StaffStatistics {
  const input = typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const finite = (v: unknown, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  const numbers = (v: unknown, length: number) => Array.isArray(v)
    ? Array.from({ length }, (_, i) => finite(v[i]))
    : Array<number>(length).fill(0);
  const mix = typeof input.actionMix === "object" && input.actionMix !== null && !Array.isArray(input.actionMix)
    ? input.actionMix as Record<string, unknown>
    : {};
  return {
    reportsHandled: finite(input.reportsHandled),
    ticketsHandled: finite(input.ticketsHandled),
    ticketsSubmitted: finite(input.ticketsSubmitted),
    moderations: finite(input.moderations),
    messages30d: finite(input.messages30d),
    voiceHours30d: finite(input.voiceHours30d),
    activityScore: finite(input.activityScore),
    activityTrend: numbers(input.activityTrend, 8),
    actionMix: {
      warnings: finite(mix.warnings),
      mutes: finite(mix.mutes),
      kicks: finite(mix.kicks),
      bans: finite(mix.bans),
    },
    avgResponseMinutes: finite(input.avgResponseMinutes),
    hourly: numbers(input.hourly, 24),
  };
}

function safeIso(value: Date | string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ApiError("bad_gateway", "Invalid stored timestamp.");
  return date.toISOString();
}

/** The only allowed shape for embedded references (teams, pickers, search). */
export function publicStaff(account: StaffAccount) {
  return { id: account.id, modId: account.staffCode, displayName: account.displayName,
    role: account.rank, rank: account.rank, avatar: account.avatarUrl, pronouns: account.pronouns ?? "",
    status: normalizeStaffStatus(account) };
}

/** Absolute gates require the actual Owner, never a grant, alias or impersonated session. */
export function requireOwner(actor: Actor) {
  if (actor.realAccount.rank !== "owner" || actor.rank !== "owner" || actor.impersonating || actor.invalidImpersonation) {
    throw new ApiError("forbidden", "Only the Owner can perform this operation.");
  }
}
