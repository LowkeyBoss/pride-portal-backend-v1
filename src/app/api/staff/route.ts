import {
  findMany,
  insertDoc,
  isDupKeyError,
  withTransaction,
  type StaffAccountDoc,
  type StaffHistoryDoc,
  type StaffActivityDoc,
} from "@/db";
import { ApiError, assertBirthday, enumValue, intValue, json, newId, nullableStr, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, hashPassword, requireActor, requirePermission } from "@/lib/auth";
import { assignableRanks, RANKS, type Rank } from "@/lib/permissions";
import { audit, getStaffOrThrow, nextStaffCode, staffByUsername } from "@/lib/services";
import { assertCloudinaryUrl } from "@/lib/media";
import { staffProfiles } from "@/lib/staff-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function validateTimezone(value: string): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format(new Date());
  } catch {
    throw new ApiError("bad_request", "`timezone` must be a valid IANA time zone.");
  }
  return value;
}

function staffSinceDate(value: string): Date {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value);
  if (!match) throw new ApiError("bad_request", "`staffSince` must use MM-DD-YYYY format.");
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new ApiError("bad_request", "`staffSince` must be a valid date.");
  }
  if (date.getTime() > Date.now()) throw new ApiError("bad_request", "`staffSince` cannot be in the future.");
  return date;
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:staff");
  // The directory, global staff cache, analytics, birthdays and management
  // views all filter client-side. Return the complete active roster here,
  // including disabled/terminated accounts, but never archived/deleted rows.
  const rows = await findMany<StaffAccountDoc>(
    "staffAccounts",
    { archivedAt: null },
    { sort: { staffCode: 1 } },
  );
  const staff = await staffProfiles(rows, {
    includePrivate: actor.permissions.has("view:staff_private"),
    includeContact: actor.permissions.has("view:staff_contact"),
  });
  return json(req, { staff });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:staff");

  const body = await readJson(req);
  const username = str(body, "username", { required: true, min: 3, max: 40 })!.toLowerCase();
  const displayName = str(body, "displayName", { required: true, max: 80 })!;
  const discordUsername = str(body, "discordUsername", { required: true, max: 100 })!;
  const discordId = str(body, "discordId", { required: true, min: 15, max: 20 })!;
  if (!/^\d{15,20}$/.test(discordId)) throw new ApiError("bad_request", "`discordId` must be a 15–20 digit Discord snowflake.");
  const email = nullableStr(body, "email", 160);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError("bad_request", "`email` must be a valid email address.");
  }
  const role = (enumValue(body, "role", RANKS) ?? enumValue(body, "rank", RANKS, true)!) as Rank;
  if (!assignableRanks(actor.rank).includes(role)) throw new ApiError("forbidden", "You cannot assign that rank.");
  const pronouns = str(body, "pronouns", { required: true, max: 40 })!;
  const timezone = validateTimezone(str(body, "timezone", { required: true, max: 80 })!);
  const birthday = assertBirthday(str(body, "birthday", { required: true, max: 5 })!);
  const birthYear = intValue(body, "birthYear");
  if (birthYear !== undefined && (birthYear < 1900 || birthYear > new Date().getUTCFullYear())) {
    throw new ApiError("bad_request", "`birthYear` is outside the supported range.");
  }
  const staffSince = str(body, "staffSince", { required: true, max: 10 })!;
  const joinedAt = staffSinceDate(staffSince);
  const tempPassword = str(body, "tempPassword", { required: true, min: 10, max: 200 })!;
  if (!/[A-Za-z]/.test(tempPassword) || !/[0-9]/.test(tempPassword)) {
    throw new ApiError("bad_request", "`tempPassword` must contain both letters and numbers.");
  }
  const avatarValue = nullableStr(body, "avatar", 700);
  const bannerValue = nullableStr(body, "banner", 700);
  const avatarUrl = avatarValue === undefined || avatarValue === null ? null : assertCloudinaryUrl(avatarValue, "`avatar`");
  const bannerUrl = bannerValue === undefined || bannerValue === null ? null : assertCloudinaryUrl(bannerValue, "`banner`");
  const mentorId = nullableStr(body, "mentorId", 120);
  if (mentorId) {
    const mentor = await getStaffOrThrow(mentorId);
    if (mentor.status !== "active" || mentor.archivedAt) throw new ApiError("bad_request", "`mentorId` must refer to an active staff account.");
  }

  if (await staffByUsername(username)) throw new ApiError("conflict", "That username is already in use.");
  const existingDiscord = await findMany<StaffAccountDoc>("staffAccounts", { discordId, archivedAt: null });
  if (existingDiscord.length) throw new ApiError("conflict", "That Discord account is already linked to staff.");

  const id = newId("staff");
  const now = new Date();
  const passwordHash = await hashPassword(tempPassword);
  let created: Awaited<ReturnType<typeof insertDoc<StaffAccountDoc>>> | null = null;
  for (let attempt = 0; attempt < 3 && !created; attempt++) {
    try {
      created = await withTransaction(async (session) => {
        const account = await insertDoc<StaffAccountDoc>("staffAccounts", {
          _id: id,
          staffCode: await nextStaffCode(session),
          username,
          email: email ?? null,
          displayName,
          passwordHash,
          rank: role,
          status: "active",
          staffStatus: "active",
          standing: "good",
          standingReason: null,
          standingScore: null,
          standingHistory: [],
          statusReason: null,
          statusSince: now,
          staffSince,
          birthYear: birthYear ?? null,
          birthdayVisible: false,
          mentorId: mentorId ?? null,
          mustChangePassword: true,
          tokenVersion: 1,
          discordId,
          discordUsername,
          avatarUrl,
          bannerUrl,
          birthday,
          timezone,
          pronouns,
          bio: "",
          joinedAt,
          lastActiveAt: null,
          settings: {},
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
          createdBy: actor.realAccount.id,
          updatedBy: actor.realAccount.id,
        }, session);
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
        }, session);
        await insertDoc<StaffActivityDoc>("staffActivity", {
          _id: newId("act"),
          staffId: id,
          kind: "account_created",
          message: `${displayName} joined the staff team`,
          href: `/dashboard/directory/${encodeURIComponent(id)}`,
          visibility: "staff",
          actorId: actor.realAccount.id,
          createdAt: now,
        }, session);
        return account;
      });
    } catch (err) {
      if (!isDupKeyError(err)) throw err;
      if (await staffByUsername(username)) throw new ApiError("conflict", "That username is already in use.");
      const linked = await findMany<StaffAccountDoc>("staffAccounts", { discordId });
      if (linked.length) throw new ApiError("conflict", "That Discord account is already linked to staff.");
      if (attempt === 2) throw new ApiError("conflict", "Could not allocate a unique staff code. Please retry.");
    }
  }
  if (!created) throw new ApiError("conflict", "Could not create the staff account. Please retry.");

  await audit({
    req,
    actor,
    action: "staff.created",
    severity: "high",
    entityType: "staff",
    entityId: id,
    metadata: { rank: role, staffCode: created.staffCode },
  });
  return json(req, { staff: created.id, modId: created.staffCode, tempPassword }, 201);
});
