import {
  collection,
  countDocs,
  findMany,
  type LoginEvent,
  type LoginEventDoc,
  type StaffAccountDoc,
} from "@/db";
import type { Filter } from "mongodb";
import { ApiError, clampLimit, escapeRegex, json } from "@/lib/http";
import { route } from "@/lib/route";
import { requireActor, requirePermission } from "@/lib/auth";
import { canActOn, isRank } from "@/lib/permissions";
import { getStaffOrThrow } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function loginRecord(row: LoginEvent, showIp: boolean) {
  return {
    id: row.id,
    at: new Date(row.createdAt).toISOString(),
    action: row.success ? "login" : "login_failed",
    severity: row.success ? "info" : "moderate",
    summary: row.success ? "Successful sign in" : "Sign-in attempt failed",
    detail: row.reason,
    success: row.success,
    method: row.method || null,
    sessionId: (row as LoginEvent & { sessionId?: string | null }).sessionId ?? null,
    ...(showIp ? { ip: row.ip } : {}),
  };
}

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:login_history");
  const url = new URL(req.url);
  const staffId = url.searchParams.get("staffId");
  const showIp = actor.permissions.has("view:ip_details");
  if (!staffId) {
    const accounts = await findMany<StaffAccountDoc>("staffAccounts", { archivedAt: null }, { sort: { staffCode: 1 } });
    const ids = accounts.map((account) => account.id);
    const counts = ids.length
      ? await (await collection<LoginEventDoc>("loginEvents")).aggregate<{
          _id: string;
          records: number;
          lastAt: Date | null;
        }>([
          { $match: { staffId: { $in: ids } } },
          { $group: { _id: "$staffId", records: { $sum: 1 }, lastAt: { $max: "$createdAt" } } },
        ]).toArray()
      : [];
    const countByStaff = new Map(counts.map((row) => [row._id, row]));
    return json(req, {
      accounts: accounts.map((account) => {
        const summary = countByStaff.get(account.id);
        return {
          id: account.id,
          modId: account.staffCode,
          username: account.username,
          displayName: account.displayName,
          avatar: account.avatarUrl,
          rank: account.rank,
          status: account.status,
          records: summary?.records ?? 0,
          lastAt: summary?.lastAt ? new Date(summary.lastAt).toISOString() : null,
        };
      }),
      canViewIp: showIp,
    });
  }

  const account = await getStaffOrThrow(staffId);
  const targetRank = isRank(account.rank) ? account.rank : "junior_mod";
  if (actor.account.id !== account.id && !canActOn(actor.rank, targetRank)) {
    throw new ApiError("forbidden", "You cannot view login history for this staff member.");
  }
  const rawLimit = url.searchParams.get("limit");
  const rawOffset = url.searchParams.get("offset");
  const limit = clampLimit(rawLimit, 25);
  const offset = rawOffset === null ? 0 : Number(rawOffset);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) {
    throw new ApiError("bad_request", "`offset` must be a non-negative integer.");
  }
  const outcome = url.searchParams.get("outcome");
  if (outcome && outcome !== "success" && outcome !== "failure") {
    throw new ApiError("bad_request", "`outcome` must be success or failure.");
  }
  const order = url.searchParams.get("order") ?? "desc";
  if (order !== "asc" && order !== "desc") throw new ApiError("bad_request", "`order` must be asc or desc.");
  const filter: Filter<LoginEventDoc> = { staffId };
  if (outcome) filter.success = outcome === "success";
  const q = url.searchParams.get("q")?.trim();
  if (q) {
    const expression = { $regex: escapeRegex(q), $options: "i" };
    filter.$or = [
      { reason: expression },
      { method: expression },
      { userAgent: expression },
    ];
  }
  const sort = { createdAt: order === "asc" ? 1 : -1, _id: order === "asc" ? 1 : -1 } as const;
  const [total, rows] = await Promise.all([
    countDocs<LoginEventDoc>("loginEvents", filter),
    findMany<LoginEventDoc>("loginEvents", filter, { sort, skip: offset, limit }),
  ]);
  return json(req, {
    account: {
      id: account.id,
      modId: account.staffCode,
      username: account.username,
      displayName: account.displayName,
      avatar: account.avatarUrl,
      rank: account.rank,
      status: account.status,
    },
    records: rows.map((row) => loginRecord(row, showIp)),
    total,
    limit,
    offset,
    canViewIp: showIp,
  });
});
