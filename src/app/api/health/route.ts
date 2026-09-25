import { getMongoClient } from "@/db";
import { mongoUri } from "@/lib/env";
import { publicCorsHeaders } from "@/lib/http";
import { route } from "@/lib/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function checkDatabase(): Promise<"connected" | "unconfigured" | "unavailable"> {
  if (!mongoUri()) return "unconfigured";
  try {
    const client = await getMongoClient();
    await client.db().command({ ping: 1 }, { timeoutMS: 4000 });
    return "connected";
  } catch {
    return "unavailable";
  }
}

async function checkCloudinary(): Promise<"configured" | "unconfigured"> {
  return process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET
    ? "configured"
    : "unconfigured";
}

export const GET = route(async (req: Request) => {
  const [database, media] = await Promise.all([checkDatabase(), checkCloudinary()]);
  const ok = database === "connected";
  return Response.json(
    {
      ok,
      service: "pride-portal-backend",
      database,
      media,
      time: new Date().toISOString(),
    },
    {
      status: ok ? 200 : 503,
      headers: { ...publicCorsHeaders(req), "Cache-Control": "no-store", Vary: "Origin" },
    },
  );
});

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,OPTIONS",
      "Access-Control-Max-Age": "600",
    },
  });
}
