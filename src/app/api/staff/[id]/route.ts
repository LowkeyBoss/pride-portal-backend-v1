import { updateById, type StaffAccountDoc } from "@/db";
import { ApiError, json, readJson, str } from "@/lib/http";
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
  const bio = str(body, "bio", { max: 1000 });
  if (bio !== undefined) patch.bio = bio;
  const pronouns = str(body, "pronouns", { max: 40 });
  if (pronouns !== undefined) patch.pronouns = pronouns;
  const timezone = str(body, "timezone", { max: 60 });
  if (timezone !== undefined) patch.timezone = timezone;
  const birthday = str(body, "birthday", { max: 5 });
  if (birthday !== undefined) {
    if (!/^\d{2}-\d{2}$/.test(birthday)) throw new ApiError("bad_request", "`birthday` must be MM-DD.");
    patch.birthday = birthday;
  }
  // Avatar/banner URLs must be genuine Cloudinary assets — arbitrary external
  // URLs are rejected to prevent malicious resource embedding.
  const avatarUrl = str(body, "avatarUrl", { max: 700 });
  if (avatarUrl !== undefined) patch.avatarUrl = assertCloudinaryUrl(avatarUrl, "`avatarUrl`");
  const bannerUrl = str(body, "bannerUrl", { max: 700 });
  if (bannerUrl !== undefined) patch.bannerUrl = assertCloudinaryUrl(bannerUrl, "`bannerUrl`");
  const email = str(body, "email", { max: 160 });
  if (email !== undefined) patch.email = email;

  if (!Object.keys(patch).length) throw new ApiError("bad_request", "No supported fields provided.");
  patch.updatedAt = new Date();
  patch.updatedBy = actor.realAccount.id;

  const updated = await updateById<StaffAccountDoc>("staffAccounts", id, patch);
  if (!updated) throw new ApiError("not_found", "Staff account not found.");
  await audit({ req, actor, action: "staff.updated", severity: "low", entityType: "staff", entityId: id, metadata: { fields: Object.keys(patch) } });
  return json(req, publicStaff(updated, { includePrivate: true, includeContact: true }));
});
