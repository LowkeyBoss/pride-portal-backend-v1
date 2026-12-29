import { assertBirthday } from "@/lib/http";
import { canActOn, isRank } from "@/lib/permissions";
import { findOneAndUpdateGet, type StaffAccountDoc } from "@/db";
import { ApiError, boolValue, json, nullableStr, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit, getStaffOrThrow } from "@/lib/services";
import { assertCloudinaryUrl } from "@/lib/media";
import { visibleStaff } from "@/lib/staff-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

function validateTimezone(value: string): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format(new Date());
  } catch {
    throw new ApiError("bad_request", "`timezone` must be a valid IANA time zone.");
  }
  return value;
}

export const GET = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  const { id } = await ctx.params;
  const self = id === actor.realAccount.id && !actor.impersonating;
  if (!self) {
    requirePermission(actor, "view:staff");
    requirePermission(actor, "view:staff_profile");
  }
  const target = await getStaffOrThrow(id);
  const [staff] = await visibleStaff(actor, [target]);
  return json(req, { staff });
});

export const PATCH = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const { id } = await ctx.params;
  const self = id === actor.realAccount.id && !actor.impersonating;
  requirePermission(actor, self ? "manage:own_profile" : "manage:other_profiles");
  const target = await getStaffOrThrow(id);
  if (!self && (actor.impersonating || !isRank(target.rank) || !canActOn(actor.rank, target.rank))) {
    throw new ApiError("forbidden", "Cannot edit this profile.");
  }

  const body = await readJson(req);
  const patch: Record<string, unknown> = {};
  // Explicit field-by-field projection; ignore administrative and credential keys.
  if (!self && body.timezone !== undefined) requirePermission(actor, "view:staff_private");
  const displayName = str(body, "displayName", { min: 2, max: 80, required: "displayName" in body });
  if (displayName !== undefined) patch.displayName = displayName;
  const bio = nullableStr(body, "bio", 1000);
  if (bio !== undefined) patch.bio = bio;
  const pronouns = nullableStr(body, "pronouns", 40);
  if (pronouns !== undefined) patch.pronouns = pronouns;
  const timezone = nullableStr(body, "timezone", 80);
  if (timezone !== undefined) patch.timezone = timezone === null ? null : validateTimezone(timezone);
  const birthdayVisible = boolValue(body, "birthdayVisible");
  if (birthdayVisible !== undefined) patch.birthdayVisible = birthdayVisible;
  if (body.birthday !== undefined) {
    if (!self) requirePermission(actor, "view:staff_private");
    const birthday = nullableStr(body, "birthday", 10);
    patch.birthday = birthday ? assertBirthday(birthday, target.staffSince ?? target.joinedAt) : null;
    patch.birthYear = birthday ? Number(birthday.slice(-4)) : null;
  }
  if (body.email !== undefined) {
    if (!self) requirePermission(actor, "view:staff_contact");
    const email = nullableStr(body, "email", 254);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError("bad_request", "Invalid email.");
    patch.email = email ?? null;
  }
  if (!self && birthdayVisible !== undefined) throw new ApiError("forbidden", "Birthday sharing is a personal choice.");
  if (body.avatar !== undefined && body.avatarUrl !== undefined) throw new ApiError("bad_request", "Use one avatar field.");
  const avatar = nullableStr(body, body.avatarUrl !== undefined ? "avatarUrl" : "avatar", 700);
  if (avatar !== undefined) patch.avatarUrl = avatar === null ? null : assertCloudinaryUrl(avatar, "`avatar`");
  const banner = nullableStr(body, "banner", 700);
  if (banner !== undefined) patch.bannerUrl = banner === null ? null : assertCloudinaryUrl(banner, "`banner`");
  if (!Object.keys(patch).length) throw new ApiError("bad_request", "No supported profile fields were provided.");

  patch.updatedAt = new Date();
  patch.updatedBy = actor.realAccount.id;
  const updated = await findOneAndUpdateGet<StaffAccountDoc>("staffAccounts", { _id: id, rank: target.rank, archivedAt: null }, patch);
  if (!updated) throw new ApiError("not_found", "Staff account not found.");
  await audit({
    req,
    actor,
    action: "staff.profile_updated",
    severity: "low",
    entityType: "staff",
    entityId: id,
    metadata: { fields: Object.keys(patch).filter((field) => field !== "updatedAt" && field !== "updatedBy") },
  });
  return json(req, {
    staff: (await visibleStaff(actor, [updated]))[0],
  });
});
