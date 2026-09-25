import {
  findMany,
  insertDoc,
  isDupKeyError,
  type StaffAccountDoc,
  type StaffHistoryDoc,
} from "@/db";
import type { Filter } from "mongodb";
import { ApiError, enumValue, escapeRegex, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import {
  assertMutationAllowed,
  hashPassword,
  publicStaff,
  requireActor,
  requirePermission,
} from "@/lib/auth";
import { assignableRanks, RANKS, type Rank } from "@/lib/permissions";
import { audit, nextStaffCode, recordActivity, staffByUsername } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:staff");
  const url = new URL(req.url);
  const q = url.searchParams.get("q");
  const rank = url.searchParams.get("rank");
  const status = url.searchParams.get("status");
  const includeArchived = url.searchParams.get("includeArchived") === "true";

  const filter: Filter<StaffAccountDoc> = {};
  if (!includeArchived) filter.archivedAt = null;
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: "i" };
    filter.$or = [{ displayName: rx }, { username: rx }, { staffCode: rx }];
  }
  if (rank) filter.rank = rank;
  if (status) filter.status = status;

  const rows = await findMany<StaffAccountDoc>("staffAccounts", filter, {
    sort: { staffCode: 1 },
  });

  return json(req, {
    items: rows.map((r) =>
      publicStaff(r, {
        includePrivate: actor.permissions.has("view:staff_private"),
        includeContact: actor.permissions.has("view:staff_contact"),
      }),
    ),
    nextCursor: null,
  });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:staff");

  const body = await readJson(req);
  const username = str(body, "username", { required: true, min: 3, max: 40 })!.toLowerCase();
  const displayName = str(body, "displayName", { required: true, max: 80 })!;
  const email = str(body, "email", { max: 160 });
  const password = str(body, "password", { required: true, min: 12, max: 200 })!;
  const rank = (enumValue(body, "rank", RANKS) ?? "junior_mod") as Rank;

  if (!assignableRanks(actor.rank).includes(rank)) {
    throw new ApiError("forbidden", "You cannot assign that rank.");
  }
  if (await staffByUsername(username)) {
    throw new ApiError("conflict", "That username is already in use.");
  }

  const id = newId("staff");
  const now = new Date();
  const passwordHash = await hashPassword(password);

  // staffCode allocation can race under concurrency — retry on collision.
  let created = null;
  for (let attempt = 0; attempt < 3 && !created; attempt++) {
    try {
      created = await insertDoc<StaffAccountDoc>("staffAccounts", {
        _id: id,
        staffCode: await nextStaffCode(),
        username,
        displayName,
        email: email ?? null,
        passwordHash,
        rank,
        status: "active",
        standing: "good",
        standingReason: null,
        statusSince: now,
        mustChangePassword: true,
        tokenVersion: 1,
        discordId: null,
        discordUsername: null,
        avatarUrl: null,
        bannerUrl: null,
        birthday: null,
        timezone: null,
        pronouns: null,
        bio: null,
        joinedAt: now,
        lastActiveAt: null,
        settings: {},
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.realAccount.id,
        updatedBy: actor.realAccount.id,
      });
    } catch (err) {
      if (isDupKeyError(err)) {
        const existing = await staffByUsername(username);
        if (existing) throw new ApiError("conflict", "That username is already in use.");
        continue; // staffCode collision — recompute and retry
      }
      throw err;
    }
  }
  if (!created) throw new ApiError("conflict", "Could not allocate a staff code. Please retry.");

  await insertDoc<StaffHistoryDoc>("staffHistory", {
    _id: newId("hist"),
    staffId: id,
    kind: "status",
    fromValue: null,
    toValue: "active",
    reason: "Account created",
    occurredAt: now,
    archivedAt: null,
    createdAt: now,
    createdBy: actor.realAccount.id,
    updatedBy: null,
  });
  await recordActivity({
    staffId: id,
    kind: "account_created",
    message: `${displayName} joined the staff team`,
    actorId: actor.realAccount.id,
  });
  await audit({ req, actor, action: "staff.created", severity: "high", entityType: "staff", entityId: id, metadata: { rank } });

  return json(req, publicStaff(created, { includePrivate: true, includeContact: true }), 201);
});
