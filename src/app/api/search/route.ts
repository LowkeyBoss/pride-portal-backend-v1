import { and, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { calendarEvents, changelogs, documents, staffAccounts } from "@/db/schema";
import { ApiError, json } from "@/lib/http";
import { route } from "@/lib/route";
import { requireActor, requirePermission } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALL_TYPES = ["documents", "staff", "changelog", "calendar"] as const;

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:search");
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  if (q.length < 2) throw new ApiError("bad_request", "`q` must be at least 2 characters.");
  if (q.length > 120) throw new ApiError("bad_request", "`q` is too long.");
  await enforceRateLimit(`search:${actor.realAccount.id}`, 60, 60 * 1000);

  const requested = (url.searchParams.get("types") ?? ALL_TYPES.join(","))
    .split(",")
    .map((t) => t.trim())
    .filter((t): t is (typeof ALL_TYPES)[number] => (ALL_TYPES as readonly string[]).includes(t));
  const pattern = `%${q.replace(/[%_]/g, (m) => `\\${m}`)}%`;
  const results: { type: string; id: string; title: string; snippet: string; href: string }[] = [];

  if (requested.includes("documents") && actor.permissions.has("view:documents")) {
    const canSeeDrafts = actor.permissions.has("view:documents_drafts");
    const rows = await db
      .select()
      .from(documents)
      .where(
        and(
          isNull(documents.archivedAt),
          canSeeDrafts
            ? sql`true`
            : or(eq(documents.status, "published"), eq(documents.authorId, actor.account.id)),
          or(ilike(documents.title, pattern), ilike(documents.body, pattern), ilike(documents.summary, pattern)),
        ),
      )
      .limit(20);
    results.push(
      ...rows.map((r) => ({
        type: "documents",
        id: r.id,
        title: r.title,
        snippet: r.summary.slice(0, 200),
        href: `/documents/${r.slug}`,
      })),
    );
  }

  if (requested.includes("staff") && actor.permissions.has("view:staff")) {
    const rows = await db
      .select()
      .from(staffAccounts)
      .where(
        and(
          isNull(staffAccounts.archivedAt),
          or(
            ilike(staffAccounts.displayName, pattern),
            ilike(staffAccounts.username, pattern),
            ilike(staffAccounts.staffCode, pattern),
          ),
        ),
      )
      .limit(20);
    results.push(
      ...rows.map((r) => ({
        type: "staff",
        id: r.id,
        title: r.displayName,
        snippet: `${r.staffCode} · ${r.rank}`,
        href: `/staff/${r.id}`,
      })),
    );
  }

  if (requested.includes("changelog") && actor.permissions.has("view:changelog")) {
    const rows = await db
      .select()
      .from(changelogs)
      .where(
        and(
          isNull(changelogs.archivedAt),
          or(ilike(changelogs.title, pattern), ilike(changelogs.body, pattern), ilike(changelogs.version, pattern)),
        ),
      )
      .limit(20);
    results.push(
      ...rows.map((r) => ({
        type: "changelog",
        id: r.id,
        title: `${r.version} — ${r.title}`,
        snippet: r.body.slice(0, 200),
        href: `/changelog#${r.id}`,
      })),
    );
  }

  if (requested.includes("calendar") && actor.permissions.has("view:calendar")) {
    const rows = await db
      .select()
      .from(calendarEvents)
      .where(
        and(
          isNull(calendarEvents.archivedAt),
          or(ilike(calendarEvents.title, pattern), ilike(calendarEvents.description, pattern)),
        ),
      )
      .limit(20);
    results.push(
      ...rows.map((r) => ({
        type: "calendar",
        id: r.id,
        title: r.title,
        snippet: r.description.slice(0, 200),
        href: `/calendar?event=${r.id}`,
      })),
    );
  }

  return json(req, { query: q, items: results, nextCursor: null });
});
