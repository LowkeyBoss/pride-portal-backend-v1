import type { NextConfig } from "next";

/**
 * Static response hardening for the API surface. CORS is deliberately NOT set
 * here: allowed origins come from the CORS_ORIGINS environment variable at
 * REQUEST time (see src/lib/cors.ts and src/proxy.ts), never from build-time
 * configuration.
 */
const API_SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Frame-Options", value: "DENY" },
  // JSON API: nothing it returns should ever be rendered, framed or scripted.
  { key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/api/:path*", headers: API_SECURITY_HEADERS }];
  },
};

export default nextConfig;
