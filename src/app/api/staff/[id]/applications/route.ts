import { findById, findMany, type ApplicationSubmissionDoc, type StaffAccountDoc } from "@/db";
import type { Filter } from "mongodb";
import { ApiError, json } from "@/lib/http";
import { route } from "@/lib/route";
import { requireActor, requirePermission } from "@/lib/auth";
import { applicationProfileHistoryDto } from "@/lib/application-profile-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  const { id } = await ctx.params;
  const ownProfile = id === actor.account.id;
  if (!ownProfile) requirePermission(actor, "view:application_submissions");

  const target = await findById<StaffAccountDoc>("staffAccounts", id);
  if (!target) throw new ApiError("not_found", "Staff account not found.");
  if (!ownProfile && !applicationHistoryIsVisible(target.settings)) return json(req, { applications: [] });

  const filter: Filter<ApplicationSubmissionDoc> = {
    $or: [{ applicantStaffId: id }, { staffId: id }],
  };
  const rows = await findMany<ApplicationSubmissionDoc>("applicationSubmissions", filter, {
    sort: { submittedAt: -1, createdAt: -1, _id: -1 },
  });
  try {
    return json(req, {
      applications: rows.map((row) => applicationProfileHistoryDto(row as unknown as Record<string, unknown>)),
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === "bad_gateway") throw error;
    throw new ApiError("bad_gateway", "The applications service returned invalid profile history.");
  }
});

function applicationHistoryIsVisible(settings: Record<string, unknown>): boolean {
  const privacy = settings.applicationPrivacy;
  if (typeof privacy !== "object" || privacy === null || Array.isArray(privacy)) return false;
  return (privacy as Record<string, unknown>).showHistory === true;
}
