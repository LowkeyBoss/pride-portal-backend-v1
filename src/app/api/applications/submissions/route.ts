import { findById, findMany, withTransaction, findOneAndUpdateGet, type ApplicationSubmissionDoc } from "@/db";
import type { Filter } from "mongodb";
import { ApiError, escapeRegex, json, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { writeAudit, getStaffOrThrow } from "@/lib/services";
import { applicationSubmissionDto, APPLICATION_SUBMISSION_STATUSES } from "@/lib/application-submission-dto";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  if(actor.impersonating || actor.invalidImpersonation) throw new ApiError("forbidden", "Application records are restricted during impersonation.");
  requirePermission(actor, "view:application_submissions");
  const q = new URL(req.url).searchParams.get("q")?.trim();
  const filter: Filter<ApplicationSubmissionDoc> = {};
  if (q) {
    if (q.length > 200) throw new ApiError("bad_request", "`q` must be at most 200 characters.");
    const rx = new RegExp(escapeRegex(q), "i");
    filter.$or = [
      { applicantName: rx },
      { applicantEmail: rx },
      { applicantContact: rx },
      { status: rx },
      { formVersion: rx },
      { "formSnapshot.title": rx },
    ];
  }
  return json(req, { submissions: await loadSubmissions(filter) });
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  if(actor.impersonating || actor.invalidImpersonation) throw new ApiError("forbidden", "Application records are restricted during impersonation.");
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:application_submissions");
  requirePermission(actor, "view:application_submissions");
  const body = await readJson<Record<string, unknown>>(req);
  const unknown = Object.keys(body).find((key) => !["id", "status", "applicantStaffId"].includes(key));
  if (unknown) throw new ApiError("bad_request", `Unsupported submission field: ${unknown}.`);
  const id = str(body, "id", { required: true, max: 160 })!;
  const patch: Record<string, unknown> = { updatedAt: new Date(), updatedBy: actor.realAccount.id };
  if (body.status !== undefined) {
    if (typeof body.status !== "string" || !(APPLICATION_SUBMISSION_STATUSES as readonly string[]).includes(body.status)) {
      throw new ApiError("bad_request", "`status` must be a supported application submission status.");
    }
    patch.status = body.status;
    patch.reviewedBy = actor.realAccount.id;
    patch.reviewedAt = new Date();
  }
  if (body.applicantStaffId !== undefined) {
    if (body.applicantStaffId !== null && typeof body.applicantStaffId !== "string") {
      throw new ApiError("bad_request", "`applicantStaffId` must be a string or null.");
    }
    patch.applicantStaffId = body.applicantStaffId;
    patch.staffId = body.applicantStaffId;
  }
  if (Object.keys(patch).length === 2) throw new ApiError("bad_request", "Provide status or applicantStaffId to update.");

  const existing = await findById<ApplicationSubmissionDoc>("applicationSubmissions", id);
  if (!existing) throw new ApiError("not_found", "Application submission not found.");
  if (typeof patch.applicantStaffId === 'string' && patch.applicantStaffId !== existing.applicantStaffId) {
    const subject = await getStaffOrThrow(patch.applicantStaffId);
    const email = existing.applicantEmail ?? existing.applicantContact;
    if (!subject.email || !email || subject.email.trim().toLowerCase() !== email.trim().toLowerCase()) {
      throw new ApiError('conflict', 'Link this response only to a profile with a matching email address.');
    }
  }
  if (patch.status === existing.status) {
    delete patch.reviewedAt;
    delete patch.reviewedBy;
  }
  await withTransaction(async session => {
    const row = await findOneAndUpdateGet<ApplicationSubmissionDoc>("applicationSubmissions", { _id: id, updatedAt: existing.updatedAt }, patch, session);
    if (!row) throw new ApiError("conflict", "Submission changed. Refresh and retry.");
    await writeAudit({ req, actor, action: "applications.submission_updated", severity: "moderate", entityType: "application_submission",
      entityId: id, metadata: { from: existing.status, to: row.status, linkChanged: body.applicantStaffId !== undefined } }, session);
  });
  return json(req, { ok: true, submissions: await loadSubmissions({}) });
});

async function loadSubmissions(filter: Filter<ApplicationSubmissionDoc>) {
  const rows = await findMany<ApplicationSubmissionDoc>("applicationSubmissions", filter, {
    sort: { submittedAt: -1, createdAt: -1, _id: -1 },
  });
  try {
    return rows.map((row) => applicationSubmissionDto(row as unknown as Record<string, unknown>));
  } catch (error) {
    if (error instanceof ApiError && error.code === "bad_gateway") throw error;
    throw new ApiError("bad_gateway", "The applications service returned an invalid submission list.");
  }
}
