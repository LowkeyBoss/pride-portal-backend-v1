import { findMany, updateById, type ApplicationSubmissionDoc } from "@/db";
import type { Filter } from "mongodb";
import {
  ApiError,
  clampLimit,
  decodeCursor,
  encodeCursor,
  enumValue,
  json,
  readJson,
  str,
} from "@/lib/http";
import { route } from "@/lib/route";
import { assertMutationAllowed, requireActor, requirePermission } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:application_submissions");
  const url = new URL(req.url);
  const limit = clampLimit(url.searchParams.get("limit"));
  const cursor = decodeCursor(url.searchParams.get("cursor"));
  const applicationId = url.searchParams.get("applicationId");
  const status = url.searchParams.get("status");
  const showIp = actor.permissions.has("view:ip_details");

  const filter: Filter<ApplicationSubmissionDoc> = {};
  if (applicationId) filter.applicationId = applicationId;
  if (status) filter.status = status;
  if (cursor) {
    filter.$or = [
      { createdAt: { $lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
    ];
  }

  const rows = await findMany<ApplicationSubmissionDoc>("applicationSubmissions", filter, {
    sort: { createdAt: -1, _id: -1 },
    limit: limit + 1,
  });

  const page = rows.slice(0, limit);
  return json(req, {
    items: page.map((r) => ({ ...r, ip: showIp ? r.ip : null })),
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(new Date(page[page.length - 1].createdAt), page[page.length - 1].id)
        : null,
  });
});

export const PATCH = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "manage:application_submissions");
  const body = await readJson(req);
  const id = str(body, "id", { required: true })!;
  const status = enumValue(body, "status", ["submitted", "reviewing", "accepted", "denied"] as const);
  const note = str(body, "reviewNote", { max: 5000 });

  const row = await updateById("applicationSubmissions", id, {
    ...(status ? { status } : {}),
    ...(note !== undefined ? { reviewNote: note } : {}),
    reviewedBy: actor.realAccount.id,
    reviewedAt: new Date(),
    updatedAt: new Date(),
  });
  if (!row) throw new ApiError("not_found", "Submission not found.");
  await audit({ req, actor, action: "applications.submission_reviewed", severity: "moderate", entityId: id, metadata: { status } });
  return json(req, row);
});
