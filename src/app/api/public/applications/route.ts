import {
  findMany,
  findOne,
  insertDoc,
  type ApplicationDoc,
  type ApplicationSubmissionDoc,
} from "@/db";
import {
  ApiError,
  clientIp,
  json,
  newId,
  publicCorsHeaders,
  readJson,
  str,
} from "@/lib/http";
import { isAllowedOrigin, isPublicOpen } from "@/lib/cors";
import { route } from "@/lib/route";
import { publicPreflight } from "@/lib/http";
import { audit, enforceRateLimit } from "@/lib/services";

export async function OPTIONS(req: Request) {
  return publicPreflight(req);
}
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function assertOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return; // server-to-server / non-browser clients
  if (!isAllowedOrigin(origin) && !isPublicOpen()) {
    throw new ApiError("forbidden", "Origin is not allowed.");
  }
}

/** Public: list open applications (no authentication). */
export const GET = route(async (req: Request) => {
  assertOrigin(req);
  const slug = new URL(req.url).searchParams.get("slug");
  const rows = slug
    ? await findMany<ApplicationDoc>("applications", { archivedAt: null, status: "open", slug })
    : await findMany<ApplicationDoc>("applications", { archivedAt: null, status: "open" });
  const items = rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    title: r.title,
    description: r.description,
    form: r.form,
  }));
  if (slug) {
    if (!items.length) throw new ApiError("not_found", "Application not found.");
    return Response.json(items[0], {
      headers: { ...publicCorsHeaders(req), "Cache-Control": "no-store", Vary: "Origin" },
    });
  }
  // `items: []` is a legitimate state (no application is currently open) and
  // is NOT an error: clients must render an "applications closed" state.
  return Response.json(
    { items, nextCursor: null },
    { headers: { ...publicCorsHeaders(req), "Cache-Control": "no-store", Vary: "Origin" } },
  );
});

/** Public: submit an application. Rate limited via MongoDB-backed buckets. */
export const POST = route(async (req: Request) => {
  assertOrigin(req);
  const body = await readJson(req);
  const slug = str(body, "slug", { required: true, max: 80 })!.toLowerCase();

  await enforceRateLimit(`public_app:ip:${clientIp(req) ?? "unknown"}`, 5, 60 * 60 * 1000);
  await enforceRateLimit(`public_app:slug:${slug}`, 120, 60 * 60 * 1000);

  const application = await findOne<ApplicationDoc>("applications", { slug });
  if (!application || application.archivedAt || application.status !== "open") {
    throw new ApiError("not_found", "That application is not currently open.");
  }

  const answersRaw = (body.answers ?? {}) as Record<string, unknown>;
  const answers: Record<string, string> = {};
  for (const field of application.form) {
    const value = answersRaw[field.key];
    if (field.required && (value === undefined || value === null || String(value).trim() === "")) {
      throw new ApiError("bad_request", `\`${field.label}\` is required.`);
    }
    if (value !== undefined && value !== null) {
      const text = String(value);
      if (text.length > 5000) throw new ApiError("bad_request", `\`${field.label}\` is too long.`);
      answers[field.key] = text;
    }
  }

  const now = new Date();
  const row = await insertDoc<ApplicationSubmissionDoc>("applicationSubmissions", {
    _id: newId("sub"),
    applicationId: application.id,
    staffId: null,
    applicantName: str(body, "applicantName", { required: true, max: 120 })!,
    applicantContact: str(body, "applicantContact", { max: 200 }) ?? null,
    answers,
    // Snapshot is immutable: submissions always render from this copy.
    formSnapshot: application.form,
    status: "submitted",
    reviewNote: null,
    reviewedBy: null,
    reviewedAt: null,
    ip: clientIp(req),
    createdAt: now,
    updatedAt: now,
  });

  await audit({
    req,
    action: "applications.public_submission",
    severity: "low",
    entityType: "application_submission",
    entityId: row.id,
    metadata: { applicationId: application.id },
  });
  return json(req, { ok: true, id: row.id }, 201);
});
