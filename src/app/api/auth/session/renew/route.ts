import { eq } from "drizzle-orm";
import { db } from "@/db";
import { staffSessions } from "@/db/schema";
import { json } from "@/lib/http";
import { route } from "@/lib/route";
import {
  assertMutationAllowed,
  createSessionToken,
  csrfCookie,
  newCsrfToken,
  requireActor,
  sessionCookie,
  sessionTimings,
} from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Renews the access token + idle timer. Never extends the absolute lifetime. */
export const POST = route(async (req: Request) => {
  const actor = await requireActor(req);
  assertMutationAllowed(req, null);
  const now = new Date();
  await db.update(staffSessions).set({ lastSeenAt: now }).where(eq(staffSessions.id, actor.sessionId));

  const token = createSessionToken(actor.sessionId, actor.realAccount.tokenVersion);
  const remainingMs = actor.session.absoluteExpiresAt.getTime() - now.getTime();
  const csrf = newCsrfToken();
  const res = json(req, {
    ok: true,
    csrfToken: csrf,
    session: sessionTimings({ ...actor.session, lastSeenAt: now }),
  });
  res.headers.append("Set-Cookie", sessionCookie(token, Math.max(remainingMs, 0)));
  res.headers.append("Set-Cookie", csrfCookie(csrf, Math.max(remainingMs, 0)));
  return res;
});
