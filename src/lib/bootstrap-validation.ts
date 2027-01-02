/** Strict, non-logging input validation for the private Owner console. */
import { ApiError } from "@/lib/errors";

export type OwnerIdentityInput = {
  username: string;
  displayName: string;
  email: string;
};

function bad(message: string): never {
  throw new ApiError("bad_request", message);
}

function text(body: Record<string, unknown>, key: string, max: number): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") bad(`\`${key}\` must be a string.`);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) bad(`\`${key}\` is empty or too long.`);
  return trimmed;
}

/** Read identity fields; resume may omit them and use the durable record. */
export function readOwnerIdentity(
  body: Record<string, unknown>,
  required: boolean,
): OwnerIdentityInput | null {
  const username = text(body, "username", 64);
  const displayName = text(body, "displayName", 120);
  const email = text(body, "email", 254);
  if (!required && !username && !displayName && !email) return null;
  if (!username || !displayName || !email) {
    bad("username, displayName, and email are required for a new Owner.");
  }
  const normalizedUsername = username.toLowerCase();
  if (!/^[a-z0-9][a-z0-9_.-]{2,63}$/.test(normalizedUsername)) {
    bad("`username` must be 3–64 characters using letters, numbers, dot, underscore, or hyphen.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad("`email` must be a valid email address.");
  return {
    username: normalizedUsername,
    displayName,
    email: email.toLowerCase(),
  };
}

function opaque(value: unknown, key: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.length || value.length > 200) {
    bad(`\`${key}\` must be a non-empty string of at most 200 characters.`);
  }
  // Passwords are opaque: deliberately do not trim or normalize them.
  return value;
}

export function readOptionalPasswordPair(
  body: Record<string, unknown>,
): { password: string; confirmation: string } | null {
  const password = opaque(body.password, "password");
  const confirmation = opaque(body.confirmPassword, "confirmPassword");
  if (!password && !confirmation) return null;
  if (!password || !confirmation) bad("Password and confirmation must be supplied together.");
  if (password !== confirmation) bad("Password confirmation does not match.");
  return { password, confirmation };
}

export function validateNewOwnerCredentials(body: Record<string, unknown>): {
  identity: OwnerIdentityInput;
  password: string;
} {
  const identity = readOwnerIdentity(body, true)!;
  const pair = readOptionalPasswordPair(body);
  if (!pair) bad("A new Owner password and confirmation are required.");
  if (
    pair.password.length < 24 ||
    !/[A-Za-z]/.test(pair.password) ||
    !/[0-9]/.test(pair.password)
  ) {
    bad("The initial Owner password must be at least 24 characters and include letters and numbers.");
  }
  return { identity, password: pair.password };
}

export function validateMfaCode(body: Record<string, unknown>): string {
  const value = body.mfaCode;
  if (typeof value !== "string" || !/^\d{6}$/.test(value.trim())) {
    bad("`mfaCode` must be a six-digit authenticator code.");
  }
  return value.trim();
}

function readOptionalDigest(
  body: Record<string, unknown>,
  key: "planDigest" | "originalPlanDigest" | "catalogDigest" | "schemaDigest",
): string | null {
  const value = body[key];
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^[a-fA-F0-9]{64}$/.test(value)) {
    bad(`\`${key}\` is invalid.`);
  }
  return value.toLowerCase();
}

export function readOptionalPlanDigest(body: Record<string, unknown>): string | null {
  return readOptionalDigest(body, "planDigest");
}

export function readOptionalOriginalPlanDigest(body: Record<string, unknown>): string | null {
  return readOptionalDigest(body, "originalPlanDigest");
}

export function readOptionalCatalogDigest(body: Record<string, unknown>): string | null {
  return readOptionalDigest(body, "catalogDigest");
}

export function readOptionalSchemaDigest(body: Record<string, unknown>): string | null {
  return readOptionalDigest(body, "schemaDigest");
}

function readOptionalId(body: Record<string, unknown>, key: "runId" | "initializationId"): string | null {
  const value = body[key];
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^[A-Za-z0-9_.-]{1,100}$/.test(value)) {
    bad(`\`${key}\` is invalid.`);
  }
  return value;
}

export function readOptionalRunId(body: Record<string, unknown>): string | null {
  return readOptionalId(body, "runId");
}

export function readOptionalInitializationId(body: Record<string, unknown>): string | null {
  return readOptionalId(body, "initializationId");
}
