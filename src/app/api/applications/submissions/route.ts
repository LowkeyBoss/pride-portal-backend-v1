import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { applicationSubmissions } from "@/db/schema";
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

  const rows = await db
    .select()
    .from(applicationSubmissions)
    .where(
      and(
        applicationId ? eq(applicationSubmissions.applicationId, applicationId) : sql`true`,
        status ? eq(applicationSubmissions.status, status) : sql`true`,
        cursor
          ? or(
              lt(applicationSubmissions.createdAt, cursor.createdAt),
              and(
                eq(applicationSubmissions.createdAt, cursor.createdAt),
                lt(applicationSubmissions.id, cursor.id),
              ),
            )
          : sql`true`,
      ),
    )
    .orderBy(desc(applicationSubmissions.createdAt), desc(applicationSubmissions.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  return json(req, {
    items: page.map((r) => ({ ...r, ip: showIp ? r.ip : null })),
    nextCursor:
      rows.length > limit && page.length
        ? encodeCursor(page[page.length - 1].createdAt, page[page.length - 1].id)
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

  const [row] = await db
    .update(applicationSubmissions)
    .set({
      ...(status ? { status } : {}),
      ...(note !== undefined ? { reviewNote: note } : {}),
      reviewedBy: actor.realAccount.id,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(applicationSubmissions.id, id))
    .returning();
  if (!row) throw new ApiError("not_found", "Submission not found.");
  await audit({ req, actor, action: "applications.submission_reviewed", severity: "moderate", entityId: id, metadata: { status } });
  return json(req, row);
});
