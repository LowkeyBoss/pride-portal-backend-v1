import { errorResponse, newRequestId, preflight } from "@/lib/http";

/**
 * Route wrapper: centralizes error handling and emits one structured log line
 * per request (request id, route, method, status, duration). Safe to use for
 * every API handler — no per-route duplication needed.
 */
export function route<C = unknown>(
  handler: (req: Request, ctx: C) => Promise<Response>,
): (req: Request, ctx: C) => Promise<Response> {
  return async (req, ctx) => {
    const started = Date.now();
    const requestId = newRequestId();
    let status = 500;
    try {
      const res = await handler(req, ctx);
      status = res.status;
      res.headers.set("X-Request-Id", requestId);
      return res;
    } catch (err) {
      const res = errorResponse(req, err);
      status = res.status;
      res.headers.set("X-Request-Id", requestId);
      return res;
    } finally {
      const pathname = (() => {
        try {
          return new URL(req.url).pathname;
        } catch {
          return "unknown";
        }
      })();
      console.log(
        JSON.stringify({
          level: status >= 500 ? "error" : "info",
          requestId,
          route: pathname,
          method: req.method,
          status,
          durationMs: Date.now() - started,
          timestamp: new Date().toISOString(),
        }),
      );
    }
  };
}

export async function OPTIONS(req: Request) {
  return preflight(req);
}
