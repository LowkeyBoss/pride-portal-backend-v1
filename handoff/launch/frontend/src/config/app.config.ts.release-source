import type { Role } from "@/lib/types";

/**
 * ============================================================================
 *  Pride Haven Staff Portal — central application configuration
 * ============================================================================
 *  This is the file to edit before deploying.
 *
 *  environment:
 *   - "demo"       → explicit local-only sample services and demo UI.
 *   - "beta"       → local sample services labelled as a beta build.
 *   - "production" → the external Pride Haven API is the only data/auth source;
 *                    this app's legacy local API handlers and demo fixtures are
 *                    not used. NODE_ENV=production always forces this mode.
 *
 *  Configure the external API with NEXT_PUBLIC_API_URL at build time. The
 *  frontend origin remains deployment-controlled; do not hardcode a Vercel host.
 * ============================================================================
 */

export type AppEnvironment = "demo" | "beta" | "production";

/**
 * Parses a numeric NEXT_PUBLIC_* policy variable. Vercel environment variables can be
 * set to an empty string, and `Number("")` is 0 — which for a token TTL would issue
 * tokens that are expired at birth (a real production login-loop failure mode). Any
 * missing, non-finite, or non-positive value therefore falls back to the default.
 */
export function parsePolicyNumber(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export interface AppConfig {
  appName: string;
  shortName: string;
  orgName: string;
  tagline: string;

  environment: AppEnvironment;
  /** Label shown on the login card in non-production environments. */
  environmentLabel: string;

  api: { baseUrl: string; timeoutMs: number };

  /** Authentication + token policy. */
  auth: {
    /** Cookie name for the legacy same-origin auth handlers used only outside production. */
    cookieName: string;
    /**
     * Session cookie owned by the external Pride Haven API. It is `HttpOnly`,
     * `Secure` and `SameSite=None`; the browser sends it with credentialed
     * cross-origin requests and this application never reads its value.
     * Verified live on 2026-10-01 (set-cookie attributes on POST /auth/login and
     * the clearing set-cookie on POST /auth/logout).
     */
    sessionCookieName: string;
    /**
     * Double-submit CSRF cookie owned by the external API. It is intentionally
     * readable by the frontend origin so its value can be echoed back in
     * `X-CSRF-Token` for state-changing requests.
     */
    csrfCookieName: string;
    /** Header the external API allows (and validates) for CSRF protection. */
    csrfHeaderName: string;
    /** Cookie carrying the signed, expiring Discord OAuth state (Phase 2). */
    oauthStateCookieName: string;
    /** Cookie carrying the signed read-only impersonation marker (Phase 2). */
    impersonationCookieName: string;
    /** Access token lifetime. After this the user must re-authenticate. */
    accessTokenTtlMinutes: number;
    /** Hard cap on a session, even with activity. */
    sessionTtlHours: number;
    /** Idle time before the session is considered stale. */
    idleTimeoutMinutes: number;
    /** Show a warning this many minutes before expiry. */
    expiryWarningMinutes: number;
    issuer: string;
    /** Demo-only credential accepted by the mock auth service. */
    demoPassword: string;
    /** Discord OAuth (production). Configured via server env vars. */
    discord: { redirectPath: string; scope: string; stateTtlSeconds: number };
  };

  /** Identity used while the backend is not connected (demo/beta only). */
  demoUser: { id: string; username: string; displayName: string; role: Role };

  features: {
    demoMode: boolean;
    demoLogin: boolean;
    discordLogin: boolean;
    showManagement: boolean;
    showAnalytics: boolean;
    showTraining: boolean;
    demoRoleSwitcher: boolean;
    impersonation: boolean;
  };

  mock: { minDelayMs: number; maxDelayMs: number; seedVersion: number };
  storage: Record<string, string>;
}

const requestedEnvironment = process.env.NEXT_PUBLIC_APP_ENV?.trim();
const nodeProduction = process.env.NODE_ENV === "production";
const environment: AppEnvironment = nodeProduction
  ? "production"
  : requestedEnvironment === "production" || requestedEnvironment === "beta"
    ? requestedEnvironment
    : "demo";
const isProduction = environment === "production";

/**
 * The production API is a separate deployment. The public base URL is configured
 * once at build time; a missing production value intentionally stays empty so
 * requests fail closed instead of falling through to this frontend's legacy /api
 * handlers. Development may still use same-origin /api when no URL is configured.
 */
export function resolveApiBaseUrl(value: string | undefined, production: boolean): string {
  const configured = value?.trim();
  if (!configured) return production ? "" : "/api";

  if (configured.startsWith("/")) {
    return !production && !configured.startsWith("//") ? configured.replace(/\/+$/, "") : "";
  }

  try {
    const url = new URL(configured);
    if (url.username || url.password || (production && url.protocol !== "https:")) return "";
    const path = url.pathname.replace(/\/+$/, "");
    const apiPath = path.endsWith("/api") ? path : `${path}/api`;
    return `${url.origin}${apiPath}`;
  } catch {
    return "";
  }
}

/** Current dashboard version, surfaced on the changelog page. */
export const DASHBOARD_VERSION = "2.1.0";

let ephemeralDemoPassword: string | undefined;
export const APP_CONFIG: AppConfig = {
  appName: "Pride Haven Staff Portal",
  shortName: "Pride Haven",
  orgName: "Pride Haven",
  tagline: "The official headquarters of the Pride Haven staff team.",

  environment,
  environmentLabel: environment === "beta" ? "Beta environment" : "Demo environment",

  api: {
    baseUrl: resolveApiBaseUrl(process.env.NEXT_PUBLIC_API_URL, isProduction),
    timeoutMs: parsePolicyNumber(process.env.NEXT_PUBLIC_API_TIMEOUT_MS, 15_000),
  },

  auth: {
    // PH_TOKEN_COOKIE, when set, is honored consistently by the middleware AND the
    // server auth code (both read this value). Defaults to "ph_token".
    cookieName: (process.env.PH_TOKEN_COOKIE ?? "").trim() || "ph_token",
    sessionCookieName: "ph_session",
    csrfCookieName: "ph_csrf",
    csrfHeaderName: "X-CSRF-Token",
    oauthStateCookieName: "ph_oauth_state",
    impersonationCookieName: "ph_impersonating",
    accessTokenTtlMinutes: parsePolicyNumber(process.env.NEXT_PUBLIC_TOKEN_TTL_MINUTES, 60),
    sessionTtlHours: parsePolicyNumber(process.env.NEXT_PUBLIC_SESSION_TTL_HOURS, 12),
    idleTimeoutMinutes: parsePolicyNumber(process.env.NEXT_PUBLIC_IDLE_TIMEOUT_MINUTES, 45),
    expiryWarningMinutes: 5,
    issuer: "pridehaven-staff-portal",
    get demoPassword() {
      if (isProduction) return "";
      return ephemeralDemoPassword ??= globalThis.crypto.randomUUID();
    },
    discord: { redirectPath: "/api/auth/discord/callback", scope: "identify email", stateTtlSeconds: 600 },
  },

  demoUser: isProduction
    ? { id: "", username: "", displayName: "", role: "moderator" }
    : { id: "PH-0001", username: "carlos", displayName: "Carlos", role: "owner" },

  features: {
    demoMode: !isProduction,
    demoLogin: !isProduction,
    discordLogin: isProduction && process.env.NEXT_PUBLIC_DISCORD_OAUTH_ENABLED === "true",
    showManagement: true,
    showAnalytics: true,
    showTraining: true,
    demoRoleSwitcher: !isProduction,
    impersonation: true,
  },

  // Bump when the mock state shape changes so stored demo data is reseeded.
  // 11: acknowledgement and isolated-draft collaboration shape.
  mock: { minDelayMs: 200, maxDelayMs: 560, seedVersion: 12 },

  storage: {
    session: "ph.session",
    theme: "ph.theme",
    accentVars: "ph.accent-vars",
    accentId: "ph.accent-id",
    accentCustom: "ph.accent-custom",
    palette: "ph.palette",
    paletteCustom: "ph.palette-custom",
    appearance: "ph.appearance",
    // Cache is only restored for the authenticated account that wrote it.
    appearanceOwner: "ph.appearance-owner",
    language: "ph.language",
    mockStore: "ph.mock-store",
    sidebar: "ph.sidebar-collapsed",
    prefs: "ph.preferences",
    demoRole: "ph.demo-role",
    impersonation: "ph.impersonation",
  },
};

/** True when the portal runs on the mock service layer with demo credentials. */
export const IS_DEMO = !isProduction;
export const IS_BETA = environment === "beta";
export const IS_PRODUCTION = isProduction;
/** Whether the login screen should advertise the demo/beta environment. */
export const SHOW_DEMO_UI = !isProduction;
