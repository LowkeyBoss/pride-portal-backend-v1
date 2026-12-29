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

const BOOTSTRAP_PAGE_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "Cache-Control", value: "private, no-store" },
  // These directives do not restrict Next's own inline hydration scripts.
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Never answer an API request with a 308: a redirect response carries no CORS
  // headers and browsers refuse to follow a redirect on a PREFLIGHT, so
  // `POST /api/auth/login/` (trailing slash) would fail as an opaque CORS error.
  // With this flag `/api/x/` is served directly, exactly like `/api/x`.
  skipTrailingSlashRedirect: true,
  async headers() {
    return [
      { source: "/api/:path*", headers: API_SECURITY_HEADERS },
      { source: "/bootstrap", headers: BOOTSTRAP_PAGE_HEADERS },
      { source: "/bootstrap/:path*", headers: BOOTSTRAP_PAGE_HEADERS },
    ];
  },
};

export default nextConfig;
