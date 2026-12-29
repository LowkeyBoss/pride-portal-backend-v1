/** Target binding, default-deny gates, and private browser-request checks. */
import { createHash } from "node:crypto";
import type { Db } from "mongodb";
import { getMongoClient } from "@/db/mongo";
import { isAllowedOrigin } from "@/lib/cors";
import { mongoDbName } from "@/lib/env";
import { ApiError } from "@/lib/errors";
import { bootstrapFeatureState } from "@/lib/bootstrap-feature";
import {
  BOOTSTRAP_ACCESS_TTL_MS,
  verifyBootstrapAccessToken,
} from "@/lib/bootstrap-mfa";
import type { BootstrapTarget } from "@/lib/bootstrap-types";

export const BOOTSTRAP_ACCESS_COOKIE = "ph_bootstrap_access";

function read(name: string): string | undefined {
  const value = process.env[name];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function refuse(message: string): never {
  throw new ApiError("forbidden", message);
}

/** Convert unexpected driver failures to a safe response without logging values. */
export function rethrowBootstrapError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  console.error(JSON.stringify({
    level: "error",
    category: "bootstrap_request_failed",
    timestamp: new Date().toISOString(),
  }));
  throw new ApiError("service_unavailable", "Bootstrap request could not be completed safely.");
}

/** Routes return the same 404 as other unavailable provisioning paths. */
export function assertBootstrapFeature(mode: "planning" | "execution"): void {
  const state = bootstrapFeatureState();
  if (!state[mode]) throw new ApiError("not_found", "No such API route.");
}

const HOSTED_QUERY_KEYS = new Set([
  "retrywrites",
  "w",
  "appname",
  "authsource",
  "authmechanism",
]);

// The real-browser CI job has a fixed, synthetic target. Keeping this binding
// exact is intentional: it is not a general CI or local-write bypass.
const DISPOSABLE_CI_BROWSER_DATABASE = "pridehaven-bootstrap-browser-test";
const DISPOSABLE_CI_BROWSER_REFERENCE = "disposable-ci-browser-test";

function isDisposableCiBrowserTarget(
  target: BootstrapTarget,
  database: string,
  parsed: URL,
): boolean {
  const query = [...parsed.searchParams.entries()];
  return read("CI") === "true" &&
    process.env.NODE_ENV === "development" &&
    read("BOOTSTRAP_ENABLED") === "true" &&
    read("BOOTSTRAP_EXECUTION_ENABLED") === "true" &&
    read("BOOTSTRAP_APPROVAL_REFERENCE") === DISPOSABLE_CI_BROWSER_REFERENCE &&
    database === DISPOSABLE_CI_BROWSER_DATABASE &&
    target.local &&
    !parsed.username &&
    !parsed.password &&
    query.length === 1 &&
    query[0][0].toLowerCase() === "directconnection" &&
    query[0][1] === "true";
}

/**
 * Parse and authorize the target without ever including the URI in an error or
 * log. Local writes require an obviously disposable database; hosted writes
 * require the same independent Atlas/backup bindings as the existing seed
 * procedure, plus a separate production approval switch.
 */
export function getBootstrapTarget(mode: "planning" | "execution"): BootstrapTarget {
  const uri = read("MONGODB_URI");
  const database = mongoDbName();
  if (!uri || !database) {
    throw new ApiError("service_unavailable", "Bootstrap database is not configured.");
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(database) || ["admin", "local", "config"].includes(database.toLowerCase())) {
    refuse("Bootstrap requires an explicit application database.");
  }

  let parsed: URL;
  let protocol: BootstrapTarget["protocol"];
  try {
    if (uri.startsWith("mongodb+srv:")) protocol = "mongodb+srv:";
    else if (uri.startsWith("mongodb:")) protocol = "mongodb:";
    else throw new Error("unsupported protocol");
    parsed = new URL(uri.replace(/^mongodb\+srv:/, "https:").replace(/^mongodb:/, "https:"));
  } catch {
    throw new ApiError("service_unavailable", "Bootstrap database target is invalid.");
  }
  if (parsed.pathname.length > 1 && parsed.pathname !== `/${database}`) {
    refuse("Bootstrap database names do not match.");
  }

  const hostname = parsed.hostname;
  const local = protocol === "mongodb:" && ["127.0.0.1", "[::1]"].includes(hostname);
  const target: BootstrapTarget = {
    database,
    hostname,
    host: parsed.host,
    protocol,
    local,
    fingerprint: createHash("sha256").update(`${protocol}//${parsed.host}/${database}`).digest("hex"),
  };

  if (local) {
    if (process.env.NODE_ENV === "production") {
      refuse("Production bootstrap must use the independently approved Atlas target.");
    }
    if (!/test/i.test(database) && read("BOOTSTRAP_ALLOW_LOCAL") !== "true") {
      refuse("Local bootstrap requires a database name containing 'test'.");
    }
    if (
      mode === "execution" &&
      process.env.CI &&
      process.env.NODE_ENV !== "test" &&
      !isDisposableCiBrowserTarget(target, database, parsed)
    ) {
      refuse("Bootstrap writes are disabled in CI outside an explicitly disposable test environment.");
    }
    return target;
  }

  if (
    process.env.NODE_ENV !== "production" ||
    read("BOOTSTRAP_ALLOW_PRODUCTION") !== "true" ||
    protocol !== "mongodb+srv:" ||
    !hostname.endsWith(".mongodb.net") ||
    [...parsed.searchParams.keys()].some((key) => !HOSTED_QUERY_KEYS.has(key.toLowerCase())) ||
    hostname !== read("APPROVED_ATLAS_HOST") ||
    database !== read("APPROVED_ATLAS_DATABASE") ||
    !read("APPROVED_BACKUP_REFERENCE")
  ) {
    refuse("Bootstrap target is not independently approved.");
  }
  if (mode === "execution" && process.env.CI) {
    refuse("Bootstrap writes are disabled in CI.");
  }
  return target;
}

/** Connect only; unlike getDb(), this never creates collections or indexes. */
export async function getBootstrapDb(target: BootstrapTarget): Promise<Db> {
  const client = await getMongoClient();
  return client.db(target.database);
}

function requestOriginAllowed(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(req.url).origin || isAllowedOrigin(origin);
  } catch {
    return false;
  }
}

/** Browser mutations must be same-origin/allow-listed and non-simple. */
export function assertBootstrapMutationRequest(req: Request): void {
  if (!requestOriginAllowed(req) || req.headers.get("x-requested-with") !== "XMLHttpRequest") {
    throw new ApiError("forbidden", "Bootstrap request origin is not allowed.");
  }
}

/** A cross-origin read is refused even if a browser somehow supplied a cookie. */
export function assertBootstrapReadRequest(req: Request): void {
  const origin = req.headers.get("origin");
  if (origin && !requestOriginAllowed(req)) {
    throw new ApiError("forbidden", "Bootstrap request origin is not allowed.");
  }
}

function cookieValue(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

/** Require the short-lived, host-only MFA access cookie bound to this target. */
export function requireBootstrapAccess(req: Request, target: BootstrapTarget): void {
  assertBootstrapReadRequest(req);
  const token = cookieValue(req, BOOTSTRAP_ACCESS_COOKIE);
  if (!token || !verifyBootstrapAccessToken(token, target.fingerprint)) {
    throw new ApiError("unauthorized", "Bootstrap MFA access is required.");
  }
}

/** Host-only, HttpOnly, SameSite=Strict cookie for the private console. */
export function bootstrapAccessCookie(token: string, maxAgeMs = BOOTSTRAP_ACCESS_TTL_MS): string {
  const parts = [
    `${BOOTSTRAP_ACCESS_COOKIE}=${token}`,
    "Path=/api/bootstrap",
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
    "SameSite=Strict",
    "HttpOnly",
  ];
  if (process.env.NODE_ENV === "production") parts.push("Secure");
  return parts.join("; ");
}
