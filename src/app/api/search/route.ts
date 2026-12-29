import {
  findMany,
  type CalendarEventDoc,
  type ChangelogDoc,
  type DocumentDoc,
  type StaffAccountDoc,
} from "@/db";
import { ApiError, escapeRegex, json } from "@/lib/http";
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
  const rx = { $regex: escapeRegex(q), $options: "i" };
  const results: { type: string; id: string; title: string; snippet: string; href: string }[] = [];

  if (requested.includes("documents") && actor.permissions.has("view:documents")) {
    const canSeeDrafts = actor.permissions.has("view:documents_drafts");
    const rows = await findMany<DocumentDoc>(
      "documents",
      {
        archivedAt: null,
        ...(canSeeDrafts ? {} : { $or: [{ status: "published" }, { authorId: actor.account.id }] }),
        $and: [{ $or: [{ title: rx }, { body: rx }, { summary: rx }] }],
      },
      { limit: 20 },
    );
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

  if (requested.includes("staff") && actor.permissions.has("view:staff_directory") && actor.permissions.has("view:staff")) {
    const rows = await findMany<StaffAccountDoc>(
      "staffAccounts",
      {
        archivedAt: null,
        status: "active",
        $or: [{ displayName: rx }, { staffCode: rx }, ...(actor.permissions.has("view:staff_private") ? [{ username: rx }] : [])],
      },
      { limit: 20 },
    );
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
    const rows = await findMany<ChangelogDoc>(
      "changelogs",
      {
        archivedAt: null, deletedAt: null,
        $and: [
          { $or: [{ status: "published" }, { status: { $exists: false }, archivedAt: null }] },
          { $or: [{ title: rx }, { description: rx }, { body: rx }, { version: rx }] },
        ],
      },
      { limit: 20 },
    );
    results.push(
      ...rows.map((r) => ({
        type: "changelog",
        id: r.id,
        title: `${r.version ? `${r.version} — ` : ""}${r.title}`,
        snippet: (r.description ?? r.body ?? "").slice(0, 200),
        href: `/changelog#${r.id}`,
      })),
    );
  }

  if (requested.includes("calendar") && actor.permissions.has("view:calendar")) {
    const rows = await findMany<CalendarEventDoc>(
      "calendarEvents",
      {
        archivedAt: null,
        $or: [{ title: rx }, { description: rx }],
      },
      { limit: 20 },
    );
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
