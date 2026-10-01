/**
 * Next.js Proxy (the Next 16 successor to middleware) for the API surface.
 *
 * Why it exists: every route handler already attaches CORS headers to its own
 * responses, but Next.js generates some API responses itself — `405` for a
 * method a route does not export, `404` for an unmatched path — and those
 * never reach a handler. Without CORS headers a browser reports them as an
 * opaque "No 'Access-Control-Allow-Origin' header" failure instead of the real
 * HTTP status. This proxy runs the same policy (src/lib/cors.ts) for every
 * /api/* request, so the browser always sees the true status and the frontend
 * can react to it.
 *
 * It never answers preflights or changes status codes: route handlers (and the
 * JSON catch-all in src/app/api/[...path]) own those. It only adds headers for
 * ORIGINS THAT ARE EXPLICITLY ALLOWED; disallowed origins get nothing (fail
 * closed).
 */
import { NextResponse, type NextRequest } from "next/server";
import { corsHeadersForPath } from "@/lib/cors";

export function proxy(request: NextRequest) {
  const response = NextResponse.next();
  for (const [name, value] of Object.entries(corsHeadersForPath(request))) {
    response.headers.set(name, value);
  }
  return response;
}

export const config = {
  matcher: "/api/:path*",
};
