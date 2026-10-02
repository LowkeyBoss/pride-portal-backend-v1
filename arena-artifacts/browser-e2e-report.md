# Real-browser E2E (Chrome)

API `http://127.0.0.1:3000` — page origin `http://localhost:4000` (allowed), `http://localhost:4001` (hostile)

| id | result | check |
| --- | --- | --- |
| K1 | PASS | GET /api/auth/session is readable cross-site and says { authenticated:false } |
| K2 | PASS | login preflight succeeds and the 401 body is readable by the page (not an opaque CORS failure) |
| K3 | PASS | an unknown API route is a readable JSON 404 (it used to surface as a CORS error) |
| K4 | PASS | a wrong HTTP method is a readable 405 (framework responses carry CORS headers) |
| K5 | PASS | a trailing-slash URL is served directly, not redirected (a redirect would break a CORS preflight) |
| K6 | INFO | double-slash URL ('//api/...', e.g. NEXT_PUBLIC_API_URL ending in '/') — BLOCKED by the browser (TypeError: Failed to fetch) — Next.js redirects '//' paths itself; the frontend must not emit '//api' |
| L1 | PASS | login succeeds cross-site |
| L2 | PASS | the freshly provisioned account is flagged mustChangePassword |
| L3 | PASS | Chrome ACCEPTED the cross-site cookies: ph_session (HttpOnly, Secure, SameSite=None) and ph_csrf (JS-readable) |
| L4 | PASS | a temporary password gates the portal (403 password_change_required), readable by the page |
| L5 | PASS | password change without CSRF token or X-Requested-With is refused (403) |
| L6 | PASS | password change with the CSRF token succeeds |
| M1 | PASS | re-login with the new password |
| M2 | PASS | remember:true -> a persistent cookie (has an expiry within 12h) |
| M3 | PASS | GET /api/auth/session returns the user, permissions and the CSRF token |
| M4 | PASS | a supplied but incorrect CSRF token is refused (403) |
| M5 | PASS | the frontend's allowlisted X-Requested-With transport works when its cross-site CSRF cookie is unreadable |
| M6 | PASS | a matching double-submit CSRF token also succeeds |
| M7 | PASS | the change persisted (re-read) |
| M8 | PASS | after a page reload the session is still recognised |
| M9 | PASS | ...and the CSRF token is recoverable from GET /api/auth/session (JS on another site cannot read the cookie) |
| M10 | PASS | ...and that recovered token authorises a mutation |
| M11 | PASS | session renew works with the recovered token |
| N1 | PASS | a non-allow-listed origin cannot READ the session response (browser blocks it) |
| N2 | PASS | its JSON login is stopped at the preflight |
| N3 | PASS | its cross-site logout response is unreadable |
| N4 | PASS | ...and the server refused it: the victim's session was NOT revoked |
| N5 | PASS | even with a valid CSRF token a hostile origin cannot mutate |
| N6 | PASS | the victim's data is untouched |
| O1 | PASS | logout succeeds |
| O2 | PASS | Chrome removed both cookies (and the cookie jar was readable before: see L3) |
| O3 | PASS | the session is gone |
| O4 | PASS | login with remember:false |
| O5 | PASS | remember:false -> browser-SESSION cookies (no expiry: gone when Chrome closes) |
| O6 | PASS | ...and it is a normal working session |

**34 passed, 0 failed**