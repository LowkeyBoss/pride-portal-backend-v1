import { errorResponse, preflight } from "@/lib/http";

export function route<C = unknown>(
  handler: (req: Request, ctx: C) => Promise<Response>,
): (req: Request, ctx: C) => Promise<Response> {
  return async (req, ctx) => {
    try {
      return await handler(req, ctx);
    } catch (err) {
      return errorResponse(req, err);
    }
  };
}

export async function OPTIONS(req: Request) {
  return preflight(req);
}
