import { json } from "@/lib/http";
import { route } from "@/lib/route";
import {
  cookieLifetimeMs,
  csrfCookie,
  getActor,
  newCsrfToken,
  publicStaff,
  readCsrfCookie,
  sessionTimings,
} from "@/lib/auth";

export { OPTIONS } from "@/lib/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A CSRF token minted by this API is 32 base64url characters. */
const CSRF_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * Who am I? Always 200 for a well-formed request: `{ authenticated: false }`
 * when there is no valid session, so the frontend can bootstrap without
 * treating "logged out" as an error.
 *
 * `csrfToken` (cookie-authenticated sessions only): the double-submit CSRF
 * cookie lives on the API's domain, so a frontend on ANOTHER site cannot read
 * it with `document.cookie`. After a page reload the SPA would otherwise have
 * no way to learn the token and every mutation would fail with 403. The token
 * is returned here — in a response that CORS only lets an allow-listed origin
 * read, with `Cache-Control: no-store` — so the SPA can restore it. If the CSRF
 * cookie is missing (expired/cleared) a fresh one is issued, so the very next
 * mutation works.
 */
export const GET = route(async (req: Request) => {
  const actor = await getActor(req);
  if (!actor) return json(req, { authenticated: false, user: null }, 200);

  let csrfToken: string | null = null;
  let issueCsrfCookie = false;
  if (actor.credential === "cookie") {
    const existing = readCsrfCookie(req);
    if (existing && CSRF_SHAPE.test(existing)) {
      csrfToken = existing;
    } else {
      csrfToken = newCsrfToken();
      issueCsrfCookie = true;
    }
  }

  const res = json(req, {
    authenticated: true,
    user: publicStaff(actor.account, { includePrivate: true, includeContact: true }),
    realUser: actor.impersonating
      ? publicStaff(actor.realAccount, { includePrivate: true, includeContact: true })
      : null,
    rank: actor.rank,
    permissions: [...actor.permissions].sort(),
    impersonating: actor.impersonating,
    impersonationMode: actor.impersonationMode,
    mustChangePassword: actor.realAccount.mustChangePassword,
    csrfToken,
    session: sessionTimings(actor.session),
  });
  if (issueCsrfCookie && csrfToken) {
    res.headers.append("Set-Cookie", csrfCookie(csrfToken, cookieLifetimeMs(actor.session)));
  }
  return res;
});
