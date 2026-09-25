/**
 * Centralized environment configuration.
 *
 * Build safety: NOTHING in this module throws at import time. Values are read
 * lazily so `next build` succeeds without any runtime secrets configured.
 * Runtime code paths that need a secret call the `require*` helpers, which
 * throw a safe, catchable error that becomes a 503 JSON response — never a
 * stack trace or secret leak.
 */
import { ApiError } from "@/lib/errors";

function read(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

function readList(name: string): string[] {
  const raw = read(name);
  if (!raw) return [];
  return raw
    .split(",")
    .map((v) => v.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

/* ------------------------------- database ---------------------------- */

export function mongoUri(): string | undefined {
  return read("MONGODB_URI");
}

export function requireMongoUri(): string {
  const uri = mongoUri();
  if (!uri) {
    throw new ApiError(
      "service_unavailable",
      "The database is not configured. Set MONGODB_URI and try again.",
    );
  }
  return uri;
}

/** Optional override; otherwise derived from the connection string. */
export function mongoDbName(): string | undefined {
  return read("MONGODB_DB");
}

/* --------------------------------- auth ------------------------------ */

export function authSecret(): string {
  const secret = read("AUTH_SECRET");
  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === "production") {
      throw new ApiError("service_unavailable", "Server auth is not configured.");
    }
    return "development-only-insecure-auth-secret";
  }
  return secret;
}

/* --------------------------------- CORS ------------------------------ */

export function corsOrigins(): string[] {
  const explicit = readList("CORS_ORIGINS");
  if (explicit.length) return [...new Set(explicit)];
  // Backwards-compatible fallbacks for older deployments.
  const legacy = [
    ...readList("FRONTEND_ORIGIN"),
    ...readList("FRONTEND_ORIGIN_STAGING"),
    ...readList("FRONTEND_ORIGIN_DEV"),
  ];
  const out = [...new Set(legacy)];
  if (process.env.NODE_ENV !== "production") out.push("http://localhost:3000");
  return [...new Set(out)];
}

/**
 * When true (or when CORS_ORIGINS contains "*"), unauthenticated PUBLIC
 * endpoints reflect any browser origin WITHOUT credentials. Authenticated
 * endpoints always require an explicitly listed origin and fail closed.
 */
export function corsPublicOpen(): boolean {
  if (read("CORS_PUBLIC_OPEN") === "true") return true;
  return readList("CORS_ORIGINS").includes("*");
}

/** First configured origin — used as the frontend base for OAuth redirects. */
export function frontendBaseUrl(): string {
  const first = corsOrigins().find((o) => o !== "*");
  if (first) return first;
  return process.env.NODE_ENV === "production" ? "" : "http://localhost:3000";
}

/* -------------------------------- cookies ---------------------------- */

export function cookieSameSiteNone(): boolean {
  return read("COOKIE_SAMESITE") === "none";
}

export function cookieDomain(): string | undefined {
  return read("COOKIE_DOMAIN");
}

/* -------------------------------- discord ---------------------------- */

export function discordClientId(): string | undefined {
  return read("DISCORD_CLIENT_ID");
}

export function discordClientSecret(): string | undefined {
  return read("DISCORD_CLIENT_SECRET");
}

export function discordRedirectUri(fallbackOrigin: string): string {
  return read("DISCORD_REDIRECT_URI") ?? `${fallbackOrigin}/api/auth/discord/callback`;
}

/* ------------------------------- cloudinary -------------------------- */

export function cloudinaryCloudName(): string | undefined {
  return read("CLOUDINARY_CLOUD_NAME");
}

export function cloudinaryApiKey(): string | undefined {
  return read("CLOUDINARY_API_KEY");
}

export function cloudinaryApiSecret(): string | undefined {
  return read("CLOUDINARY_API_SECRET");
}

export function requireCloudinary(): { cloudName: string; apiKey: string; apiSecret: string } {
  const cloudName = cloudinaryCloudName();
  const apiKey = cloudinaryApiKey();
  const apiSecret = cloudinaryApiSecret();
  if (!cloudName || !apiKey || !apiSecret) {
    throw new ApiError("service_unavailable", "Media uploads are not configured.");
  }
  return { cloudName, apiKey, apiSecret };
}
