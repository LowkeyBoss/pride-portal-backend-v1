import { updateById, type StaffAccountDoc } from "@/db";
import { ApiError, boolValue, json, nullableStr, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit, getStaffOrThrow } from "@/lib/services";
import { assertCloudinaryUrl } from "@/lib/media";
import { staffProfile } from "@/lib/staff-dto";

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
  requirePermission(actor, "view:staff");
  const { id } = await ctx.params;
  const target = await getStaffOrThrow(id);
  const self = target.id === actor.account.id;
  const staff = await staffProfile(target, {
    includePrivate: self || actor.permissions.has("view:staff_private"),
    includeContact: self || actor.permissions.has("view:staff_contact"),
  });
  return json(req, { staff });
});

export const PATCH = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const { id } = await ctx.params;
  if (id !== actor.account.id) {
    throw new ApiError("forbidden", "The profile endpoint only updates your own profile.");
  }
  requirePermission(actor, "manage:own_profile");

  const body = await readJson(req);
  const patch: Record<string, unknown> = {};
  const displayName = str(body, "displayName", { max: 80 });
  if (displayName !== undefined) patch.displayName = displayName;
  const bio = nullableStr(body, "bio", 1000);
  if (bio !== undefined) patch.bio = bio;
  const pronouns = nullableStr(body, "pronouns", 40);
  if (pronouns !== undefined) patch.pronouns = pronouns;
  const timezone = nullableStr(body, "timezone", 80);
  if (timezone !== undefined) patch.timezone = timezone === null ? null : validateTimezone(timezone);
  const birthdayVisible = boolValue(body, "birthdayVisible");
  if (birthdayVisible !== undefined) patch.birthdayVisible = birthdayVisible;
  const avatar = nullableStr(body, "avatar", 700);
  if (avatar !== undefined) patch.avatarUrl = avatar === null ? null : assertCloudinaryUrl(avatar, "`avatar`");
  const banner = nullableStr(body, "banner", 700);
  if (banner !== undefined) patch.bannerUrl = banner === null ? null : assertCloudinaryUrl(banner, "`banner`");
  if (!Object.keys(patch).length) throw new ApiError("bad_request", "No supported profile fields were provided.");

  patch.updatedAt = new Date();
  patch.updatedBy = actor.realAccount.id;
  const updated = await updateById<StaffAccountDoc>("staffAccounts", id, patch);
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
    staff: await staffProfile(updated, { includePrivate: true, includeContact: true }),
  });
});
