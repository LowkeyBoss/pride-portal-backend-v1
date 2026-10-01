import { getMongoClient } from "@/db";
import {
  authSecretConfigured,
  cookieDomain,
  cookieSameSiteNone,
  discordConfigured,
  mongoUri,
} from "@/lib/env";
import { corsDiagnostics } from "@/lib/cors";
import { publicCorsHeaders, publicPreflight } from "@/lib/http";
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

/**
 * Public liveness + deployment-configuration probe. Everything here is
 * non-secret: it reports WHETHER things are configured (never their values)
 * so an operator can confirm what the DEPLOYED build actually sees — an
 * environment variable that exists in the hosting dashboard but was not part
 * of the running deployment shows up here as "unconfigured".
 *
 *   GET /api/health?origin=https://app.example.com
 *     -> cors.originAllowed tells whether that frontend origin is recognised.
 */
export const GET = route(async (req: Request) => {
  const originParam = new URL(req.url).searchParams.get("origin");
  const [database, media] = await Promise.all([checkDatabase(), checkCloudinary()]);
  const ok = database === "connected";

  const cors = corsDiagnostics(originParam === null ? undefined : originParam.slice(0, 200));
  const cookies = {
    sameSite: cookieSameSiteNone() ? "none" : "lax",
    secure: process.env.NODE_ENV === "production" || cookieSameSiteNone(),
    domainScoped: Boolean(cookieDomain()),
  };
  const warnings: string[] = [];
  if (cors.configuredOrigins === 0) {
    warnings.push("No credentialed CORS origins are configured; browsers will be blocked. Set CORS_ORIGINS.");
  }
  if (cors.invalidEntries > 0) {
    warnings.push("Some CORS origin entries are invalid and were ignored. Use full origins such as https://app.example.com.");
  }
  if (!authSecretConfigured()) {
    warnings.push("AUTH_SECRET is missing or shorter than 16 characters; sign-in is unavailable.");
  }

  return Response.json(
    {
      ok,
      service: "pride-portal-backend",
      database,
      media,
      auth: { secretConfigured: authSecretConfigured() },
      discord: discordConfigured() ? "configured" : "unconfigured",
      cors,
      cookies,
      deployment: {
        environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? null,
        commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
        ref: process.env.VERCEL_GIT_COMMIT_REF ?? null,
      },
      warnings,
      time: new Date().toISOString(),
    },
    {
      status: ok ? 200 : 503,
      headers: { ...publicCorsHeaders(req), "Cache-Control": "no-store", Vary: "Origin" },
    },
  );
});

export async function OPTIONS(req: Request) {
  return publicPreflight(req);
}
