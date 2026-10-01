import { updateById, type StaffAccountDoc } from "@/db";
import { ApiError, assertBirthday, json, nullableStr, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, publicStaff, requireActor, requirePermission } from "@/lib/auth";
import { audit, getStaffOrThrow } from "@/lib/services";
import { assertCloudinaryUrl } from "@/lib/media";
import { canActOn, isRank } from "@/lib/permissions";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:staff");
  const { id } = await ctx.params;
  const target = await getStaffOrThrow(id);
  const self = target.id === actor.account.id;
  return json(
    req,
    publicStaff(target, {
      includePrivate: self || actor.permissions.has("view:staff_private"),
      includeContact: self || actor.permissions.has("view:staff_contact"),
    }),
  );
});

export const PATCH = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  const { id } = await ctx.params;
  const target = await getStaffOrThrow(id);
  const self = target.id === actor.account.id;

  if (self) requirePermission(actor, "manage:own_profile");
  else {
    requirePermission(actor, "manage:other_profiles");
    const targetRank = isRank(target.rank) ? target.rank : "junior_mod";
    if (!canActOn(actor.rank, targetRank)) {
      throw new ApiError("forbidden", "You cannot modify a staff member at or above your rank.");
    }
  }

  const body = await readJson(req);
  const patch: Record<string, unknown> = {};
  const displayName = str(body, "displayName", { max: 80 });
  if (displayName) patch.displayName = displayName;
  // Optional profile text can be CLEARED by sending null (or "").
  const bio = nullableStr(body, "bio", 1000);
  if (bio !== undefined) patch.bio = bio;
  const pronouns = nullableStr(body, "pronouns", 40);
  if (pronouns !== undefined) patch.pronouns = pronouns;
  const timezone = nullableStr(body, "timezone", 60);
  if (timezone !== undefined) patch.timezone = timezone;
  const birthday = nullableStr(body, "birthday", 5);
  if (birthday !== undefined) patch.birthday = birthday === null ? null : assertBirthday(birthday);
  // Avatar/banner URLs must be genuine Cloudinary assets — arbitrary external
  // URLs are rejected to prevent malicious resource embedding.
  const avatarUrl = nullableStr(body, "avatarUrl", 700);
  if (avatarUrl !== undefined) {
    patch.avatarUrl = avatarUrl === null ? null : assertCloudinaryUrl(avatarUrl, "`avatarUrl`");
  }
  const bannerUrl = nullableStr(body, "bannerUrl", 700);
  if (bannerUrl !== undefined) {
    patch.bannerUrl = bannerUrl === null ? null : assertCloudinaryUrl(bannerUrl, "`bannerUrl`");
  }
  const email = nullableStr(body, "email", 160);
  if (email !== undefined) {
    if (email !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiError("bad_request", "`email` must be a valid email address.");
    }
    patch.email = email;
  }

  if (!Object.keys(patch).length) throw new ApiError("bad_request", "No supported fields provided.");
  patch.updatedAt = new Date();
  patch.updatedBy = actor.realAccount.id;

  const updated = await updateById<StaffAccountDoc>("staffAccounts", id, patch);
  if (!updated) throw new ApiError("not_found", "Staff account not found.");
  await audit({ req, actor, action: "staff.updated", severity: "low", entityType: "staff", entityId: id, metadata: { fields: Object.keys(patch) } });
  return json(req, publicStaff(updated, { includePrivate: true, includeContact: true }));
});
