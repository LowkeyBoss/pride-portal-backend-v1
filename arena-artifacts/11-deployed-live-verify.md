# Live verification — https://pride-portal-backend-v1-eta.vercel.app

Frontend origin under test: `https://staff-portal-dev-v1.vercel.app`  
Authenticated sequence: no (no credentials supplied)  
Result: **51 passed, 1 failed (1 critical, 0 hardening), 2 skipped, 5 info**

| id | section | check | result | detail |
|---|---|---|---|---|
| A1 | A | GET /api/health is 200 with ok=true | PASS |  |
| A2 | A | database reports connected | PASS |  |
| A3 | A | media (Cloudinary) | INFO | configured |
| A3b | A | the unauthenticated health probe does not publish the CORS allow-list | PASS |  |
| A4 | A | deployed build | INFO | env=production commit=542be07 ref=main |
| A5 | A | deployed CORS_ORIGINS recognises https://staff-portal-dev-v1.vercel.app | PASS |  |
| A6 | A | cookie mode on deployment | INFO | {"sameSite":"none","secure":true,"domainScoped":false} |
| B1 | B | preflight POST /api/auth/login from the frontend origin -> 2xx | PASS |  |
| B2 | B | preflight echoes the exact origin + Allow-Credentials: true | PASS |  |
| B3 | B | preflight allows POST and the CSRF / content-type headers | PASS |  |
| B4 | B | preflight sets Vary: Origin | PASS |  |
| B5 | B | GET /api/auth/session -> 200 + ACAO echo + credentials | PASS |  |
| B6 | B | unauthenticated session probe body is { authenticated:false, user:null } | PASS |  |
| B7 | B | POST /api/auth/login with bad credentials -> 401 invalid_credentials | PASS |  |
| B8 | B | ...and the 401 still carries CORS headers (browser can read it) | PASS |  |
| B9 | B | 401 on a protected route carries CORS headers | PASS |  |
| B10 | B | disallowed origin: preflight rejected (403) with no CORS headers | PASS |  |
| B11 | B | disallowed origin: response carries no CORS headers | PASS |  |
| B12 | B | `Origin: null` is never allowed | PASS |  |
| B13 | B | cross-site POST from a disallowed origin is refused (403) | PASS |  |
| B14 | B | 404 for an unknown API route carries CORS headers | PASS |  |
| B15 | B | 404 for an unknown API route is JSON { error, code } | PASS |  |
| B16 | B | 405 (wrong method) carries CORS headers | PASS |  |
| B19 | B | trailing-slash URL (/api/auth/session/) is served directly with CORS headers, not redirected | PASS |  |
| B20 | B | preflight on a trailing-slash URL (/api/auth/login/) succeeds (browsers cannot follow redirects on preflight) | PASS |  |
| B21 | B | double-slash URL (//api/auth/session — e.g. API base URL with a trailing slash + '/api/...') | INFO | HTTP 308 -> /api/auth/session ACAO=none (a redirect has no CORS headers; the frontend must not emit '//api') |
| B17 | B | preflight succeeds on 18 sampled routes | PASS |  |
| B18 | B | never `Access-Control-Allow-Origin: *` together with credentials | PASS |  |
| B2.1 | B2 | POST /api/auth/logout (no session) -> 200 with CORS headers | PASS |  |
| B2.2 | B2 | session cookie attributes: HttpOnly, Path=/, Max-Age=0 on logout | PASS |  |
| B2.3 | B2 | CSRF cookie is readable by JS (not HttpOnly) | PASS |  |
| B2.4 | B2 | cookies are Secure | PASS |  |
| B2.5 | B2 | cookies use SameSite=none (a cross-site frontend REQUIRES None => COOKIE_SAMESITE=none on the backend) | PASS |  |
| B3.1 | B3 | API responses are `X-Content-Type-Options: nosniff` and `Cache-Control: ...no-store` | PASS |  |
| B3.2 | B3 | API responses lock down framing and content (`X-Frame-Options: DENY`, CSP `default-src 'none'`) | PASS |  |
| B3.3 | B3 | HSTS is sent over https | PASS |  |
| B3.4 | B3 | no framework fingerprint (`X-Powered-By`) | PASS |  |
| B3.5 | B3 | every response carries an X-Request-Id for log correlation | PASS |  |
| B3.6 | B3 | `Vary` includes Origin (a shared cache must never serve one origin's CORS answer to another) | PASS |  |
| C1 | C | 12 setup/seed/register/reset/debug paths all return 404 | PASS |  |
| D1 | D | 37 protected GET routes -> 401 { code: unauthorized } | PASS |  |
| D2 | D | 14 protected mutations without a session -> 401 | PASS |  |
| D3 | D | forged Bearer token -> 401 | PASS |  |
| D4 | D | forged session cookie -> unauthenticated | PASS |  |
| E1 | E | login: malformed JSON -> 400 | PASS |  |
| E2 | E | login: JSON `null` body -> 400 (not a 500) | PASS |  |
| E3 | E | login: JSON array body -> 400 | PASS |  |
| E4 | E | login: missing fields -> 400 | PASS |  |
| E5 | E | login: `identifier` instead of `username` -> 400 | PASS |  |
| E6 | E | login: NoSQL operator objects -> 400 | PASS |  |
| E7 | E | login: oversized body -> 413 | PASS |  |
| E8 | E | public application POST is refused (400 missing fields, or 404 while closed) | PASS |  |
| F1 | F | GET /api/public/applications matches { open, closedMessage, opensAt, form } | PASS |  |
| F2 | F | CORS headers present for the frontend origin | PASS |  |
| F3 | F | public application state | INFO | open=true form=appform_22d49f42fca5a89136487416 |
| F4 | F | the published form uses the complete frontend question/settings DTO | PASS |  |
| G1 | G | configured Discord OAuth redirects to discord.com with a signed state | FAIL | HTTP 503 Location= |
| H1 | H | login rate limit burst | SKIP | only runs with LIVE_E2E=1 so production accounts are never locked out |
| I0 | I | authenticated checks | SKIP | LIVE_USERNAME / LIVE_PASSWORD not provided (use env vars or CI secrets) |
