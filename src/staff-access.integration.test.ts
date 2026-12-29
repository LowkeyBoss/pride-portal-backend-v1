/**
 * Five local staff identities, on a new single-node Mongo replica set only.
 * No external URL, reset, Owner replacement, credential output or shared password.
 * Each rank test also runs on its own (only its issuers are provisioned first).
 */
import { createHash } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { countDocs, findMany, type AuditLogDoc, type StaffAccountDoc, type StaffSessionDoc } from "@/db";
import { hashPassword, parseSessionToken, verifyPassword } from "@/lib/auth";
import { computeEffectivePermissions, type Rank } from "@/lib/permissions";
import { staffByUsername } from "@/lib/services";
import { GET as session } from "@/app/api/auth/session/route";
import { POST as change } from "@/app/api/auth/password/route";
import { GET as dashboard } from "@/app/api/dashboard/summary/route";
import { GET as settings } from "@/app/api/settings/route";
import { GET as permissions } from "@/app/api/permissions/effective/route";
import { PUT as override } from "@/app/api/permissions/route";
import { GET as directory, POST as create } from "@/app/api/staff/route";
import { PATCH as administer } from "@/app/api/staff/administration/route";
import {
  authed, call, FRONTEND, loginAs, parseSetCookies, randomPassword, seedAccount,
  startTestDatabase, type Session,
} from "@/test-harness";

const db = await startTestDatabase({ isolatedReplicaSet: true });
afterAll(() => db.stop());

const roster = {
  owner: { username: "test.owner", displayName: "Test Owner" },
  admin: { username: "test.admin", displayName: "Test Admin" },
  senior_mod: { username: "test.senior_moderator", displayName: "Test Senior Moderator" },
  moderator: { username: "test.moderator", displayName: "Test Moderator" },
  junior_mod: { username: "test.junior_moderator", displayName: "Test Junior Moderator" },
} satisfies Record<Rank, { username: string; displayName: string }>;
const profile = { birthday: "02-29-2000", staffSince: "02-29-2024", pronouns: "they/them", timezone: "UTC" };
const active = new Map<Rank, { id: string; login: Session }>();
const issued = new Set<string>();

async function provision(rank: Rank, tempPassword: string) {
  const identity = roster[rank];
  if (rank === "owner") {
    // Refuse even a non-Owner record. Never use the older harness's conflict recovery.
    expect(await countDocs<StaffAccountDoc>("staffAccounts", {})).toBe(0);
    const owner = await seedAccount({
      ...identity, ...profile, joinedAt: "02-29-2024", rank,
      passwordHash: await hashPassword(tempPassword), mustChangePassword: true,
    }, { insertOnly: true });
    return owner.id;
  }
  const issuer = await activate(rank === "admin" ? "owner" : "admin");
  const response = await call(create, "POST", "/api/staff", authed(issuer.login, {
    origin: FRONTEND,
    body: {
      ...identity, ...profile, role: rank, tempPassword,
      // Optional fields may be absent, null or blank. Authority fields are server-owned.
      ...(rank === "moderator" ? { birthYear: 2000, discordId: "", discordUsername: null } : {}),
      mustChangePassword: false, tokenVersion: 999, permissions: ["manage:permissions"],
    },
  }));
  expect(response.status).toBe(201);
  expect(Object.keys(response.body).sort()).toEqual(["modId", "staff"]);
  const id = response.body.staff as string;
  const audits = await findMany<AuditLogDoc>("auditLogs", { action: "staff.created", entityId: id });
  expect(audits.length).toBe(1);
  expect(audits[0].actorId).toBe(issuer.id);
  expect(audits[0].metadata).toEqual({ rank, staffCode: response.body.modId });
  return id;
}

async function activate(rank: Rank): Promise<{ id: string; login: Session }> {
  const existing = active.get(rank);
  if (existing) return existing;
  const temporary = randomPassword();
  const digest = createHash("sha256").update(temporary).digest("hex");
  const id = await provision(rank, temporary);
  expect(issued.has(digest)).toBe(false);
  issued.add(digest);
  const { username } = roster[rank];
  const pending = (await staffByUsername(username))!;
  expect(pending.id).toBe(id);
  expect(pending.discordId).toBeNull();
  expect(pending.discordUsername).toBeNull();
  expect(pending.email).toBeNull();
  expect(pending.birthday).toBe("02-29-2000");
  expect(pending.birthYear ?? null).toBe(rank === "owner" ? null : 2000);
  expect(pending.joinedAt).toBe("02-29-2024");
  expect(pending.mustChangePassword).toBe(true);
  expect(pending.tokenVersion).toBe(1);
  expect(pending.passwordHash.startsWith("scrypt$")).toBe(true);
  expect(await verifyPassword(temporary, pending.passwordHash)).toBe(true);
  expect(JSON.stringify(pending).includes(temporary)).toBe(false);

  const first = await loginAs(username.toUpperCase(), temporary);
  expect(first.status).toBe(200);
  const second = await loginAs(username, temporary);
  expect(second.status).toBe(200);
  const probe = await call(session, "GET", "/api/auth/session", authed(first));
  expect(probe.body.authenticated).toBe(true);
  expect(probe.body.permissions).toEqual([]);
  for (const body of [first.body, probe.body]) {
    expect(body.mustChangePassword).toBe(true);
    expect(Object.keys(body.user as object).sort()).toEqual(["accountStatus", "id", "mustChangePassword", "rank", "tokenVersion"]);
    expect(JSON.stringify(body).includes(temporary)).toBe(false);
  }
  for (const [handler, method, path] of [
    [permissions, "GET", "/api/permissions/effective"], [dashboard, "GET", "/api/dashboard/summary"],
    [directory, "GET", "/api/staff"], [settings, "GET", "/api/settings"], [create, "POST", "/api/staff"],
  ] as const) {
    const denied = await call(handler, method, path, authed(first));
    expect(denied.status, path).toBe(403);
    expect(denied.body.code, path).toBe("password_change_required");
  }

  const replacement = ` ${randomPassword()} `; // Whitespace is part of the credential.
  const replace = (current: string, next: string) => call(change, "POST", "/api/auth/password",
    authed(first, { origin: FRONTEND, body: { current, next } }));
  expect((await replace(temporary, temporary)).status).toBe(400);
  expect((await replace(temporary, ` ${temporary}`)).status).toBe(400);
  expect((await replace(temporary, temporary.slice(0, 8))).status).toBe(400);
  expect((await replace(randomPassword(), replacement)).status).toBe(403);
  expect((await staffByUsername(username))?.mustChangePassword).toBe(true);
  const attempts = await Promise.all([replace(temporary, replacement), replace(temporary, replacement)]);
  expect(attempts.map((r) => r.status).sort()).toEqual([200, 401]);
  const cookies = parseSetCookies(attempts.find((r) => r.status === 200)!.res);
  expect(Boolean(cookies.ph_session && cookies.ph_session !== first.cookies.ph_session)).toBe(true);
  const refreshed = await call(session, "GET", "/api/auth/session", { cookies });
  expect(refreshed.body.authenticated).toBe(true);
  expect(refreshed.body.mustChangePassword).toBe(false);
  expect(refreshed.body.tokenVersion).toBe(2);
  expect((await call(permissions, "GET", "/api/permissions/effective", { cookies })).status).toBe(200);
  expect((await call(dashboard, "GET", "/api/dashboard/summary", { cookies })).status).toBe(200);
  for (const stale of [first, second]) {
    expect((await call(directory, "GET", "/api/staff", authed(stale))).status).toBe(401);
    expect((await call(directory, "GET", "/api/staff", { bearer: stale.token })).status).toBe(401);
  }
  expect((await loginAs(username, temporary)).status).toBe(401);
  expect((await loginAs(username, replacement.trim())).status).toBe(401);
  const updated = (await staffByUsername(username))!;
  expect(await verifyPassword(replacement, updated.passwordHash)).toBe(true);
  expect(await verifyPassword(temporary, updated.passwordHash)).toBe(false);
  const changes = await findMany<AuditLogDoc>("auditLogs", { entityId: id, action: "auth.password_changed" });
  expect(changes.length).toBe(1);
  expect(changes[0].actorId).toBe(id);
  const history = JSON.stringify(await findMany<AuditLogDoc>("auditLogs"));
  expect([temporary, replacement, pending.passwordHash, updated.passwordHash].some((text) => history.includes(text))).toBe(false);
  const login = await loginAs(username, replacement);
  expect(login.status).toBe(200);
  active.set(rank, { id, login });
  return { id, login };
}

describe.runIf(db.ready)("isolated local staff", () => {
  it.each(Object.keys(roster) as Rank[])("%s: first login, rotation, session and server permissions", async (rank) => {
    const { id, login } = await activate(rank);
    const access = await call(permissions, "GET", "/api/permissions/effective", authed(login));
    expect(access.status).toBe(200);
    expect(access.body.user).toMatchObject({ id, rank, accountStatus: "active", tokenVersion: 2 });
    expect(access.body.permissions).toEqual([...computeEffectivePermissions(rank, [])].sort());
    expect((access.body.permissions as string[]).includes("create:staff")).toBe(rank === "owner" || rank === "admin");
    expect((access.body.permissions as string[]).includes("manage:permissions")).toBe(rank === "owner");
    expect((await call(dashboard, "GET", "/api/dashboard/summary", authed(login))).status).toBe(200);
    expect(await countDocs<StaffAccountDoc>("staffAccounts", { rank: "owner", archivedAt: null })).toBe(1);
  });

  it("does not establish sessions for unknown or missing credentials or expose anonymous resources", async () => {
    const missing = await loginAs("missing.staff", randomPassword());
    expect(missing.status).toBe(401);
    expect(missing.body.code).toBe("invalid_credentials");
    expect(missing.res.headers.has("set-cookie")).toBe(false);
    expect((await loginAs("", randomPassword())).status).toBe(400);
    expect((await loginAs(roster.owner.username, "")).status).toBe(400);
    expect((await call(session, "GET", "/api/auth/session")).body.authenticated).toBe(false);
    expect((await call(dashboard, "GET", "/api/dashboard/summary")).status).toBe(401);
    expect((await call(create, "POST", "/api/staff")).status).toBe(401);
  });

  it("denies an incomplete staff identity on login and on existing-session reads, without storing a bad record", async () => {
    const services = await import("@/lib/services");
    const store = await import("@/db");
    const { login } = await activate("moderator");
    const account = (await staffByUsername(roster.moderator.username))!;
    const sessionId = parseSessionToken(login.token)!.sid;
    const live = await store.findById<StaffSessionDoc>("staffSessions", sessionId);
    const password = randomPassword();
    const incomplete = { ...account, rank: "", passwordHash: await hashPassword(password) };
    try {
      vi.spyOn(services, "staffByUsername").mockResolvedValueOnce(incomplete);
      const rejected = await loginAs(account.username, password);
      expect(rejected.status).toBe(401);
      expect(rejected.res.headers.has("set-cookie")).toBe(false);
      vi.spyOn(store, "findById").mockResolvedValueOnce(live).mockResolvedValueOnce(incomplete);
      const denied = await call(dashboard, "GET", "/api/dashboard/summary", authed(login));
      expect(denied.status).toBe(401);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("rejects malformed required fields, dates, passwords and partial Discord links before inserting", async () => {
    const admin = await activate("admin");
    const base = { ...roster.junior_mod, ...profile, role: "junior_mod", tempPassword: randomPassword() };
    const before = await countDocs<StaffAccountDoc>("staffAccounts", {});
    for (const patch of [
      { username: "ab" }, { username: "has spaces" }, { username: "a@b.invalid" }, { username: "x".repeat(41) },
      { displayName: "  " }, { pronouns: " " }, { timezone: "Invalid/Zone" }, { role: undefined },
      { role: "invalid" }, { rank: "owner" }, { birthday: undefined }, { birthday: "" }, { birthday: "04-31" },
      { birthday: "2024-02-29" }, { birthday: "2-29" }, { birthday: "13-01" }, { staffSince: null },
      { staffSince: "2024-02-29" }, { staffSince: "02-29-2023" }, { staffSince: "01-01-9999" },
      { birthYear: 1900 }, { birthYear: 1896 }, { birthYear: 2000.5 }, { birthYear: "2000" },
      { discordUsername: "unpaired" }, { discordId: "100000000000000001" }, { discordUsername: "invalid", discordId: "x" },
      { tempPassword: undefined }, { tempPassword: randomPassword().slice(0, 9) },
      { tempPassword: randomPassword().replace(/\d/g, "x") }, { tempPassword: randomPassword().repeat(7) },
    ]) {
      const result = await call(create, "POST", "/api/staff", authed(admin.login, { body: { ...base, ...patch } }));
      expect(result.status, Object.keys(patch).join(",")).toBe(400);
    }
    expect(await countDocs<StaffAccountDoc>("staffAccounts", {})).toBe(before);
  });

  it("enforces rank ceilings and self-protection, with exactly one non-archived Owner and no duplicates", async () => {
    const owner = await activate("owner");
    const admin = await activate("admin");
    const junior = await activate("junior_mod");
    const base = { ...profile, ...roster.admin, tempPassword: randomPassword() };
    for (const [issuer, role] of [[admin, "admin"], [admin, "owner"], [owner, "owner"], [junior, "junior_mod"]] as const) {
      const denied = await call(create, "POST", "/api/staff", authed(issuer.login, { body: { ...base, role } }));
      expect(denied.status).toBe(403);
    }
    const duplicate = await call(create, "POST", "/api/staff", authed(owner.login, { body: { ...base, role: "admin" } }));
    expect(duplicate.status).toBe(409);
    for (const staffId of [admin.id, owner.id]) {
      const self = await call(administer, "PATCH", "/api/staff/administration", authed(admin.login, {
        body: { action: "role", staffId, role: "owner" },
      }));
      expect(self.status).toBe(403);
    }
    const grant = await call(override, "PUT", "/api/permissions", authed(admin.login, {
      body: { scope: "user", target: admin.id, permission: "manage:permissions", effect: "allow" },
    }));
    expect(grant.status).toBe(403);
    expect(await countDocs<StaffAccountDoc>("staffAccounts", { rank: "owner" })).toBe(1);
    expect(await countDocs<StaffAccountDoc>("staffAccounts", {})).toBe(active.size);
  });
});
