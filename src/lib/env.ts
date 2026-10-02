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

/** Split a list value into trimmed entries, tolerating quotes and brackets. */
function originEntries(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[\s,;]+/)
    .map((piece) => piece.trim().replace(/^[\s"'`[\]]+|[\s"'`[\]]+$/g, ""))
    .filter(Boolean);
}

function isWildcardOrNull(entry: string): boolean {
  return entry === "*" || entry.toLowerCase() === "null";
}

function toOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Parse a list of browser origins from an environment value.
 *
 * Deliberately forgiving about HOW the list was typed into a dashboard (commas,
 * semicolons, spaces or newlines as separators; stray quotes/brackets; a path
 * or trailing slash after the origin) and strict about WHAT each entry is: it
 * must be an http(s) URL, and is reduced to its canonical origin
 * (`https://Example.com/app/` -> `https://example.com`). The literals `*` and
 * `null` pass through so the CORS layer can recognise and refuse them. Entries
 * that are not valid origins are dropped and reported once via a structured
 * log line instead of silently never matching.
 */
export function parseOriginList(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const entry of originEntries(raw)) {
    if (isWildcardOrNull(entry)) {
      out.push(entry.toLowerCase());
      continue;
    }
    const origin = toOrigin(entry);
    if (origin) out.push(origin);
    else reportInvalidOrigin(entry);
  }
  return out;
}

const reportedInvalidOrigins = new Set<string>();
function reportInvalidOrigin(entry: string) {
  if (reportedInvalidOrigins.has(entry)) return;
  reportedInvalidOrigins.add(entry);
  console.warn(
    JSON.stringify({
      level: "warn",
      category: "cors_origin_invalid",
      timestamp: new Date().toISOString(),
      message:
        "Ignoring a CORS origin that is not a valid http(s) origin. Include the scheme, e.g. https://app.example.com",
      entryLength: entry.length,
    }),
  );
}

function readList(name: string): string[] {
  return parseOriginList(read(name));
}

/** Number of configured origin entries rejected as malformed (diagnostics only). */
export function corsInvalidEntryCount(): number {
  const names = ["CORS_ORIGINS", "FRONTEND_ORIGIN", "FRONTEND_ORIGIN_STAGING", "FRONTEND_ORIGIN_DEV"];
  let invalid = 0;
  for (const name of names) {
    for (const entry of originEntries(read(name))) {
      if (!isWildcardOrNull(entry) && !toOrigin(entry)) invalid++;
    }
  }
  return invalid;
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

/** True when AUTH_SECRET is present and long enough to sign session tokens. */
export function authSecretConfigured(): boolean {
  const secret = read("AUTH_SECRET");
  return Boolean(secret && secret.length >= 16);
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

/**
 * Frontend base URL used for OAuth redirects. `FRONTEND_URL` is the explicit,
 * unambiguous setting; otherwise fall back to the first configured CORS
 * origin (legacy behaviour).
 */
export function frontendBaseUrl(): string {
  const explicit = parseOriginList(read("FRONTEND_URL")).find((o) => o !== "*" && o !== "null");
  if (explicit) return explicit;
  const first = corsOrigins().find((o) => o !== "*" && o !== "null");
  if (first) return first;
  return process.env.NODE_ENV === "production" ? "" : "http://localhost:3000";
}

/* -------------------------------- cookies ---------------------------- */

/**
 * Cross-site cookie mode. Case-insensitive on purpose: `COOKIE_SAMESITE=None`
 * (the attribute's own spelling) must not silently degrade to Lax, which would
 * make the browser drop the session cookie on every cross-site request.
 */
export function cookieSameSiteNone(): boolean {
  return read("COOKIE_SAMESITE")?.toLowerCase() === "none";
}

export function cookieDomain(): string | undefined {
  return read("COOKIE_DOMAIN");
}

/* -------------------------------- discord ---------------------------- */

export function discordConfigured(): boolean {
  return Boolean(read("DISCORD_CLIENT_ID") && read("DISCORD_CLIENT_SECRET"));
}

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
    throw new ApiError("media_storage_unavailable", "Media uploads are not configured.");
  }
  return { cloudName, apiKey, apiSecret };
}
