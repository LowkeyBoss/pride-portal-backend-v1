import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { applicationSubmissions } from "@/db/schema";
import { json } from "@/lib/http";
import { route } from "@/lib/route";
import { requireActor, requirePermission } from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (req, ctx) => {
  const actor = await requireActor(req);
  const { id } = await ctx.params;
  if (id !== actor.account.id) requirePermission(actor, "view:application_submissions");
  const showIp = actor.permissions.has("view:ip_details");
  const rows = await db
    .select()
    .from(applicationSubmissions)
    .where(eq(applicationSubmissions.staffId, id))
    .orderBy(desc(applicationSubmissions.createdAt));
  return json(req, { items: rows.map((r) => ({ ...r, ip: showIp ? r.ip : null })), nextCursor: null });
});
