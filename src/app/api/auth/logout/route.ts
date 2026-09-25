import { eq } from "drizzle-orm";
import { db } from "@/db";
import { staffSessions } from "@/db/schema";
import { json } from "@/lib/http";
import { route } from "@/lib/route";
import { clearCookies, getActor } from "@/lib/auth";
import { audit } from "@/lib/services";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request) => {
  const actor = await getActor(req);
  if (actor) {
    await db
      .update(staffSessions)
      .set({ revokedAt: new Date() })
      .where(eq(staffSessions.id, actor.sessionId));
    await audit({ req, actor, action: "auth.logout", severity: "low" });
  }
  const res = json(req, { ok: true });
  for (const c of clearCookies()) res.headers.append("Set-Cookie", c);
  return res;
});
