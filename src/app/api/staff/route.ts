import { dayKey, utcDay } from "@/lib/dates";
import { calendarDay } from "@/lib/http";
import {
  findMany,
  findOne,
  insertDoc,
  isDupKeyError,
  withTransaction,
  type StaffAccountDoc,
  type StaffHistoryDoc,
  type StaffActivityDoc,
} from "@/db";
import { ApiError, assertBirthday, enumValue, json, newId, nullableStr, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, hashPassword, newPasswordInput, requireActor, requirePermission } from "@/lib/auth";
import { assignableRanks, RANKS } from "@/lib/permissions";
import { getStaffOrThrow, nextStaffCode, staffByUsername, writeAudit } from "@/lib/services";
import { assertCloudinaryUrl } from "@/lib/media";
import { visibleStaff } from "@/lib/staff-dto";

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

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:staff");
  requirePermission(actor, "view:staff_directory");
  const params = new URL(req.url).searchParams;
  const q = (params.get("q") ?? "").trim().toLowerCase();
  if (q.length > 100) throw new ApiError("bad_request", "Search is too long.");
  const rank = params.get("rank");
  const administrative = actor.permissions.has("manage:staff");
  const includeArchived = administrative && params.get("includeArchived") === "true";
  const rows = await findMany<StaffAccountDoc>("staffAccounts", {
    ...(!includeArchived ? { archivedAt: null } : {}), ...(!administrative ? { status: "active" } : {}),
    ...(rank ? { rank } : {}),
  }, { sort: { staffCode: 1 } });
  const filtered = rows.filter(row => !q || [row.staffCode, row.displayName,
    ...(actor.permissions.has("view:staff_private") ? [row.username] : [])].some(v => v.toLowerCase().includes(q)));
  const staff = await visibleStaff(actor, filtered, true);
  return json(req, { staff });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:staff");

  const body = await readJson(req);
  const username = str(body, "username", { required: true, min: 3, max: 40 })!.toLowerCase();
  if (!/^[a-z0-9_.-]{3,40}$/.test(username)) {
    throw new ApiError("bad_request", "Use letters, numbers, dots, underscores or hyphens in the username.");
  }
  const displayName = str(body, "displayName", { required: true, min: 2, max: 80 })!;
  // Unlinked accounts store null, never a shared sentinel or empty indexed ID.
  const discordUsername = nullableStr(body, "discordUsername", 100) ?? null;
  const discordId = nullableStr(body, "discordId", 20) ?? null;
  if (!!discordUsername !== !!discordId) {
    throw new ApiError("bad_request", "Provide both Discord username and ID, or leave both blank.");
  }
  if (discordId && !/^\d{15,20}$/.test(discordId)) {
    throw new ApiError("bad_request", "`discordId` must be a 15–20 digit Discord snowflake.");
  }
  const email = nullableStr(body, "email", 160);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError("bad_request", "`email` must be a valid email address.");
  }
  const legacyRank = enumValue(body, "rank", RANKS);
  const role = enumValue(body, "role", RANKS) ?? legacyRank;
  if (!role) throw new ApiError("bad_request", "`role` is required.");
  if (legacyRank && role !== legacyRank) throw new ApiError("bad_request", "`role` and `rank` must match.");
  if (!assignableRanks(actor.rank).includes(role)) throw new ApiError("forbidden", "You cannot assign that rank.");
  const pronouns = str(body, "pronouns", { required: true, min: 1, max: 40 })!;
  const timezone = validateTimezone(str(body, "timezone", { required: true, max: 80 })!);
  const staffSince = calendarDay(body.staffSince, "staffSince");
  if (dayKey(staffSince) > dayKey(utcDay(new Date()))) throw new ApiError("bad_request", "Staff join date cannot be in the future.");
  const birthday = assertBirthday(str(body, "birthday", { required: true, max: 10 })!, staffSince);
  const birthYear = Number(birthday.slice(-4));
  if (body.birthYear != null && body.birthYear !== birthYear) throw new ApiError("bad_request", "Birth year must match birthday.");
  const joinedAt = staffSince;
  const tempPassword = newPasswordInput(body, "tempPassword");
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
  if (discordId && await findOne<StaffAccountDoc>("staffAccounts", { discordId })) {
    throw new ApiError("conflict", "That Discord account is already linked to staff.");
  }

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
          birthYear,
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
        await writeAudit({
          req,
          actor,
          action: "staff.created",
          severity: "high",
          entityType: "staff",
          entityId: id,
          metadata: { rank: role, staffCode: account.staffCode },
        }, session);
        return account;
      });
    } catch (err) {
      if (!isDupKeyError(err)) throw err;
      if (await staffByUsername(username)) throw new ApiError("conflict", "That username is already in use.");
      if (discordId && await findOne<StaffAccountDoc>("staffAccounts", { discordId })) {
        throw new ApiError("conflict", "That Discord account is already linked to staff.");
      }
      if (attempt === 2) throw new ApiError("conflict", "Could not allocate a unique staff code. Please retry.");
    }
  }
  if (!created) throw new ApiError("conflict", "Could not create the staff account. Please retry.");

  // The issuer already holds the temporary password; never echo it back.
  return json(req, { staff: created.id, modId: created.staffCode }, 201);
});
