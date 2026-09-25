import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { applications, applicationSubmissions } from "@/db/schema";
import {
  ApiError,
  clientIp,
  corsHeaders,
  isAllowedOrigin,
  json,
  newId,
  readJson,
  str,
} from "@/lib/http";
import { route } from "@/lib/route";
import { audit, enforceRateLimit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function assertOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) return; // server-to-server / non-browser clients
  if (!isAllowedOrigin(origin)) throw new ApiError("forbidden", "Origin is not allowed.");
}

/** Public: list open applications (no authentication). */
export const GET = route(async (req: Request) => {
  assertOrigin(req);
  const slug = new URL(req.url).searchParams.get("slug");
  const rows = await db
    .select()
    .from(applications)
    .where(and(isNull(applications.archivedAt), eq(applications.status, "open")));
  const items = rows
    .filter((r) => !slug || r.slug === slug)
    .map((r) => ({ id: r.id, slug: r.slug, title: r.title, description: r.description, form: r.form }));
  if (slug) {
    if (!items.length) throw new ApiError("not_found", "Application not found.");
    return Response.json(items[0], { headers: { ...corsHeaders(req), "Cache-Control": "no-store" } });
  }
  return Response.json({ items }, { headers: { ...corsHeaders(req), "Cache-Control": "no-store" } });
});

/** Public: submit an application. Rate limited via PostgreSQL advisory locks. */
export const POST = route(async (req: Request) => {
  assertOrigin(req);
  const body = await readJson(req);
  const slug = str(body, "slug", { required: true, max: 80 })!.toLowerCase();

  await enforceRateLimit(`public_app:ip:${clientIp(req) ?? "unknown"}`, 5, 60 * 60 * 1000);
  await enforceRateLimit(`public_app:slug:${slug}`, 120, 60 * 60 * 1000);

  const [application] = await db.select().from(applications).where(eq(applications.slug, slug));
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

  const [row] = await db
    .insert(applicationSubmissions)
    .values({
      id: newId("sub"),
      applicationId: application.id,
      applicantName: str(body, "applicantName", { required: true, max: 120 })!,
      applicantContact: str(body, "applicantContact", { max: 200 }) ?? null,
      answers,
      // Snapshot is immutable: submissions always render from this copy.
      formSnapshot: application.form,
      ip: clientIp(req),
    })
    .returning();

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
