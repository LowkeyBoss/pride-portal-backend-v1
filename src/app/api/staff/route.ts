import { and, asc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { staffAccounts, staffHistory } from "@/db/schema";
import { ApiError, enumValue, json, newId, readJson, str } from "@/lib/http";
import { route } from "@/lib/route";
import {
  assertMutationAllowed,
  hashPassword,
  publicStaff,
  requireActor,
  requirePermission,
} from "@/lib/auth";
import { assignableRanks, RANKS, type Rank } from "@/lib/permissions";
import { audit, nextStaffCode, recordActivity } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request) => {
  const actor = await requireActor(req);
  requirePermission(actor, "view:staff");
  const url = new URL(req.url);
  const q = url.searchParams.get("q");
  const rank = url.searchParams.get("rank");
  const status = url.searchParams.get("status");
  const includeArchived = url.searchParams.get("includeArchived") === "true";

  const rows = await db
    .select()
    .from(staffAccounts)
    .where(
      and(
        includeArchived ? sql`true` : isNull(staffAccounts.archivedAt),
        q
          ? or(
              ilike(staffAccounts.displayName, `%${q}%`),
              ilike(staffAccounts.username, `%${q}%`),
              ilike(staffAccounts.staffCode, `%${q}%`),
            )
          : sql`true`,
        rank ? eq(staffAccounts.rank, rank) : sql`true`,
        status ? eq(staffAccounts.status, status) : sql`true`,
      ),
    )
    .orderBy(asc(staffAccounts.staffCode));

  return json(req, {
    items: rows.map((r) =>
      publicStaff(r, {
        includePrivate: actor.permissions.has("view:staff_private"),
        includeContact: actor.permissions.has("view:staff_contact"),
      }),
    ),
    nextCursor: null,
  });
});

export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, actor);
  requirePermission(actor, "create:staff");

  const body = await readJson(req);
  const username = str(body, "username", { required: true, min: 3, max: 40 })!.toLowerCase();
  const displayName = str(body, "displayName", { required: true, max: 80 })!;
  const email = str(body, "email", { max: 160 });
  const password = str(body, "password", { required: true, min: 12, max: 200 })!;
  const rank = (enumValue(body, "rank", RANKS) ?? "junior_mod") as Rank;

  if (!assignableRanks(actor.rank).includes(rank)) {
    throw new ApiError("forbidden", "You cannot assign that rank.");
  }
  const [existing] = await db
    .select({ id: staffAccounts.id })
    .from(staffAccounts)
    .where(eq(staffAccounts.username, username));
  if (existing) throw new ApiError("conflict", "That username is already in use.");

  const id = newId("staff");
  const created = await db
    .insert(staffAccounts)
    .values({
      id,
      staffCode: await nextStaffCode(),
      username,
      displayName,
      email: email ?? null,
      passwordHash: await hashPassword(password),
      rank,
      mustChangePassword: true,
      createdBy: actor.realAccount.id,
      updatedBy: actor.realAccount.id,
    })
    .returning();

  await db.insert(staffHistory).values({
    id: newId("hist"),
    staffId: id,
    kind: "status",
    toValue: "active",
    reason: "Account created",
    createdBy: actor.realAccount.id,
  });
  await recordActivity({
    staffId: id,
    kind: "account_created",
    message: `${displayName} joined the staff team`,
    actorId: actor.realAccount.id,
  });
  await audit({ req, actor, action: "staff.created", severity: "high", entityType: "staff", entityId: id, metadata: { rank } });

  return json(req, publicStaff(created[0], { includePrivate: true, includeContact: true }), 201);
});
