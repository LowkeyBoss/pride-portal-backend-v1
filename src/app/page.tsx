/**
 * Static backend landing page. Deliberately does NO database work so the
 * production build never requires MongoDB, Cloudinary, or any other runtime
 * service. All real functionality lives under /api/*.
 */
export const dynamic = "force-static";

export default function HomePage() {
  return (
    <main className="wrap">
      <section className="card">
        <p className="eyebrow">Pride Haven Staff Portal</p>
        <h1>Backend API</h1>
        <p>
          This deployment serves the Staff Portal API only. There is no UI here — the frontend is a
          separate project that talks to this backend over HTTPS.
        </p>
        <ul>
          <li>
            Health check:{" "}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- an API route handler, not a page */}
            <a href="/api/health">/api/health</a>
          </li>
          <li>
            Authenticated API base: <code>/api/*</code>
          </li>
        </ul>
      </section>
    </main>
  );
}
