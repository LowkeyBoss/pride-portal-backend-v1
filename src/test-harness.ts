import { utcDay } from "@/lib/dates";
/**
 * Shared helpers for the MongoDB-backed integration test files.
 * Test-only: never imported by route code.
 *
 * Database selection, in order:
 *  1. TEST_MONGODB_URI — any reachable MongoDB (CI service container, or
 *     `docker run --rm -p 27017:27017 mongo:7` locally). Every test FILE gets
 *     its own uniquely named database (TEST_MONGODB_DB prefix, default
 *     "pridehaven-integration-test") which is DROPPED when the file finishes,
 *     so files can run in parallel. Never point this at data you care about.
 *  2. mongodb-memory-server (downloads a mongod binary on first run;
 *     environments blocking fastdl.mongodb.org cannot use this path).
 *  3. Not ready: `ready` is false and the caller's `describe.runIf(ready)`
 *     blocks are skipped, so unit tests always run. Transactional suites can
 *     request `requireTransactions`; bootstrap suites also require a loopback
 *     external target and fail in CI rather than silently skipping.
 */
import { randomBytes } from "crypto";
import { MongoClient } from "mongodb";
import { MongoMemoryReplSet, MongoMemoryServer } from "mongodb-memory-server";
import { hashPassword } from "@/lib/auth";
import { insertDoc, isDupKeyError } from "@/db/mongo";
import { nextStaffCode } from "@/lib/services";
import type { StaffAccountDoc } from "@/db";

export const API = "https://api.example.test";
/** The one origin the test deployment lists in CORS_ORIGINS. */
export const FRONTEND = "https://app.example.test";
export const PASSWORD = "correct-horse-password-12";

export type Cookies = Record<string, string>;
export type Handler = (req: Request, ctx?: any) => Promise<Response>;

export type TestDatabase = { ready: boolean; stop: () => Promise<void> };

function isLoopbackMongoUri(uri: string): boolean {
  try {
    const parsed = new URL(uri.replace(/^mongodb\+srv:/, "https:").replace(/^mongodb:/, "https:"));
    return parsed.protocol === "https:" &&
      uri.startsWith("mongodb:") &&
      !parsed.host.includes(",") &&
      ["127.0.0.1", "[::1]"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

async function assertReplicaSet(uri: string): Promise<void> {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5_000 });
  try {
    const hello = await client.db("admin").command({ hello: 1 });
    if (typeof hello.setName !== "string" || !hello.setName) {
      throw new Error("TEST_MONGODB_URI must identify a replica set for transactional tests.");
    }
  } finally {
    await client.close().catch(() => undefined);
  }
}

export type TestDatabaseOptions = {
  /** Use a fresh in-memory replica set and ignore TEST_MONGODB_URI. */
  isolatedReplicaSet?: boolean;
  /** Require a replica set; useful for suites that need multi-document transactions. */
  requireTransactions?: boolean;
  /** Refuse remote TEST_MONGODB_URI hosts before opening a connection. */
  requireLoopback?: boolean;
};

/** The isolated replica set always owns a fresh mongod, never an external URI. */
export async function startTestDatabase({
  isolatedReplicaSet = false,
  requireTransactions = false,
  requireLoopback = false,
}: TestDatabaseOptions = {}): Promise<TestDatabase> {
  const env = process.env as Record<string, string | undefined>;
  env.NODE_ENV = "test";
  env.AUTH_SECRET = "integration-test-secret-long-enough";
  env.CORS_ORIGINS = FRONTEND;
  delete env.COOKIE_SAMESITE;
  delete env.COOKIE_DOMAIN;

  let memory: MongoMemoryServer | MongoMemoryReplSet | undefined;
  let external = false;
  let externalUriSelected = false;
  let ready = false;
  try {
    const uri = isolatedReplicaSet ? undefined : env.TEST_MONGODB_URI?.trim();
    if (uri) {
      externalUriSelected = true;
      if (requireLoopback && !isLoopbackMongoUri(uri)) {
        throw new Error("Refusing a remote test database; use a loopback disposable replica set.");
      }
      const prefix = env.TEST_MONGODB_DB?.trim() || "pridehaven-integration-test";
      // Every test file DROPS its database when it finishes, so the name must
      // be recognisably disposable: refuse anything that could collide with a
      // real application database (e.g. the persistent "pridehaven").
      if (!/test/i.test(prefix)) {
        throw new Error(
          `TEST_MONGODB_DB="${prefix}" is not obviously disposable; refusing to run a destructive suite against it. Use a name containing "test".`,
        );
      }
      if (requireTransactions) await assertReplicaSet(uri);
      env.MONGODB_URI = uri;
      env.MONGODB_DB = `${prefix}-${randomBytes(4).toString("hex")}`;
      external = true;
    } else {
      memory = isolatedReplicaSet || requireTransactions
        ? await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } })
        : await MongoMemoryServer.create();
      env.MONGODB_URI = memory.getUri();
      env.MONGODB_DB = `pridehaven-test-${randomBytes(4).toString("hex")}`;
    }
    ready = true;
  } catch (err) {
    // Driver errors can include a connection string. Never echo one from an
    // external test target into CI logs; retain diagnostics for local memory.
    const detail = externalUriSelected
      ? "external test database target validation or connection failed"
      : err instanceof Error ? err.message : String(err);
    console.warn(`[integration] Skipping MongoDB-backed tests: ${detail}`);
  }

  return {
    ready,
    stop: async () => {
      if (ready) {
        try {
          const { getDb, getMongoClient } = await import("@/db/mongo");
          if (external) await (await getDb()).dropDatabase();
          await (await getMongoClient()).close();
          (globalThis as Record<string, unknown>).__prideMongoClientPromise = undefined;
          (globalThis as Record<string, unknown>).__prideMongoIndexesPromise = undefined;
        } catch {
          console.warn("[integration] Cleanup failed; the disposable database may require manual cleanup.");
        }
      }
      await memory?.stop();
    },
  };
}

/* ------------------------------- cookies ------------------------------ */

export function rawSetCookies(res: Response): string[] {
  const h = res.headers as Headers & { getSetCookie?: () => string[] };
  return typeof h.getSetCookie === "function" ? h.getSetCookie.call(res.headers) : [];
}

export function parseSetCookies(res: Response): Cookies {
  const out: Cookies = {};
  for (const c of rawSetCookies(res)) {
    const [pair] = c.split(";");
    const eq = pair.indexOf("=");
    if (eq > 0) out[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  return out;
}

export function cookieHeader(cookies: Cookies): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

/** Attribute map of one raw Set-Cookie line, e.g. { name, value, httponly: true, samesite: "None" }. */
export function cookieAttributes(raw: string): Record<string, string | true> {
  const [pair, ...attrs] = raw.split(";").map((p) => p.trim());
  const eq = pair.indexOf("=");
  const out: Record<string, string | true> = { name: pair.slice(0, eq), value: pair.slice(eq + 1) };
  for (const a of attrs) {
    const i = a.indexOf("=");
    if (i === -1) out[a.toLowerCase()] = true;
    else out[a.slice(0, i).toLowerCase()] = a.slice(i + 1);
  }
  return out;
}

/* ------------------------------- calling ------------------------------ */

let ipCounter = 0;
/**
 * A fresh client address per call. The API rate-limits by client IP, and
 * requests without X-Forwarded-For all share one "unknown" bucket — dozens of
 * logins from one test file would otherwise trip the real 20-per-10-minutes
 * login limit. Tests that exercise the limiter pass an explicit `ip`.
 */
function nextIp(): string {
  ipCounter += 1;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
}

export type CallOptions = {
  body?: unknown;
  /** Send this exact text as the body (for malformed-JSON tests). */
  rawBody?: string;
  cookies?: Cookies;
  csrf?: string;
  bearer?: string;
  origin?: string;
  ip?: string;
  headers?: Record<string, string>;
  /** Dynamic route params, e.g. { id: "staff_x" } for /api/staff/[id]. */
  params?: Record<string, string>;
};

export type CallResult = {
  status: number;
  body: Record<string, unknown>;
  text: string;
  res: Response;
};

export async function call(
  handler: Handler,
  method: string,
  path: string,
  opts: CallOptions = {},
): Promise<CallResult> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined || opts.rawBody !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (opts.cookies) headers.Cookie = cookieHeader(opts.cookies);
  if (opts.csrf) headers["X-CSRF-Token"] = opts.csrf;
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  if (opts.origin !== undefined) headers.Origin = opts.origin;
  headers["X-Forwarded-For"] = opts.ip ?? nextIp();
  Object.assign(headers, opts.headers);

  const body =
    opts.rawBody !== undefined
      ? opts.rawBody
      : opts.body !== undefined
        ? JSON.stringify(opts.body)
        : undefined;
  const ctx = opts.params ? { params: Promise.resolve(opts.params) } : undefined;
  const res = await handler(new Request(`${API}${path}`, { method, headers, body }), ctx);

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* non-JSON (e.g. preflight) */
  }
  return { status: res.status, body: parsed, text, res };
}

/** Failure message that includes the response body, so CI logs explain themselves. */
export function describeResult(r: CallResult): string {
  return `HTTP ${r.status} ${r.text.slice(0, 400)}`;
}

/* ------------------------------ accounts ------------------------------ */

/** Per-operation test secret. Keep it in memory; never put it in a test title or assertion diff. */
export function randomPassword(): string {
  let value: string;
  do { value = randomBytes(24).toString("base64url"); } while (!/[a-z]/i.test(value) || !/[0-9]/.test(value));
  return value;
}

export async function seedAccount(
  overrides: Partial<StaffAccountDoc> & { username: string },
  { insertOnly = false } = {},
): Promise<StaffAccountDoc & { id: string }> {
  const now = new Date();
  const base = {
    _id: `staff_${randomBytes(12).toString("hex")}`,
    email: null,
    displayName: overrides.username,
    passwordHash: overrides.passwordHash ?? await hashPassword(PASSWORD),
    rank: "junior_mod",
    status: "active",
    standing: "good",
    standingReason: null,
    statusSince: now,
    mustChangePassword: false,
    tokenVersion: 1,
    discordId: null,
    discordUsername: null,
    avatarUrl: null,
    bannerUrl: null,
    birthday: null,
    timezone: null,
    pronouns: null,
    bio: null,
    joinedAt: utcDay(now),
    lastActiveAt: null,
    settings: {},
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    createdBy: null,
    updatedBy: null,
    ...overrides,
  };
  // Staff codes are allocated exactly as the API does (max + 1); retry if a
  // concurrent seed or API call claimed the same code first.
  for (let attempt = 0; attempt < 8; attempt++) {
    const doc = { ...base, staffCode: overrides.staffCode ?? (await nextStaffCode()) } as StaffAccountDoc;
    try {
      await insertDoc("staffAccounts", doc);
      return { ...doc, id: doc._id };
    } catch (err) {
      if (insertOnly || !isDupKeyError(err)) throw err;
      const keyPattern = (err as { keyPattern?: Record<string, unknown> }).keyPattern ?? {};
      if ("username" in keyPattern) throw new Error(`duplicate username ${overrides.username}`);
      // The database guarantees exactly one ACTIVE owner (`active_owner_uq`).
      // A test file seeds several scenarios, so a fresh scenario archives the
      // owner a previous one left behind instead of colliding with it.
      if ("rank" in keyPattern || "archivedAt" in keyPattern) {
        if (overrides.rank && overrides.rank !== "owner") throw err;
        await retireActiveOwner();
        continue;
      }
      if (overrides.staffCode) throw err;
      continue;
    }
  }
  throw new Error(`could not allocate a staff code for ${overrides.username}`);
}

/** Archive whichever account currently holds the single active-owner slot. */
async function retireActiveOwner(): Promise<void> {
  const { updateOneGet } = await import("@/db/mongo");
  await updateOneGet<StaffAccountDoc>("staffAccounts", { rank: "owner", archivedAt: null }, { archivedAt: new Date() });
}

export type Session = {
  status: number;
  body: Record<string, unknown>;
  res: Response;
  cookies: Cookies;
  csrf: string;
  token: string;
};

export async function loginAs(
  username: string,
  password: string = PASSWORD,
  opts: CallOptions = {},
): Promise<Session> {
  const { POST } = await import("@/app/api/auth/login/route");
  const r = await call(POST, "POST", "/api/auth/login", {
    ...opts,
    body: { username, password },
  });
  return {
    status: r.status,
    body: r.body,
    res: r.res,
    cookies: parseSetCookies(r.res),
    csrf: String(r.body.csrfToken ?? ""),
    token: String(r.body.accessToken ?? ""),
  };
}

export type Actors = Record<
  "owner" | "admin" | "senior" | "mod" | "junior",
  { id: string; username: string; session: Session }
>;

/** One logged-in account per rank (owner > admin > senior_mod > moderator > junior_mod). */
export async function seedActors(prefix: string): Promise<Actors> {
  const ranks = {
    owner: "owner",
    admin: "admin",
    senior: "senior_mod",
    mod: "moderator",
    junior: "junior_mod",
  } as const;
  const out = {} as Actors;
  for (const [key, rank] of Object.entries(ranks) as [keyof typeof ranks, string][]) {
    const username = `${prefix}-${key}`;
    const account = await seedAccount({ username, rank });
    const session = await loginAs(username);
    if (session.status !== 200) {
      throw new Error(`seed login failed for ${username}: HTTP ${session.status}`);
    }
    out[key] = { id: account.id, username, session };
  }
  return out;
}

/** Authenticated request options for a seeded session (cookies + CSRF). */
export function authed(session: Session, extra: CallOptions = {}): CallOptions {
  return { cookies: session.cookies, csrf: session.csrf, ...extra };
}
