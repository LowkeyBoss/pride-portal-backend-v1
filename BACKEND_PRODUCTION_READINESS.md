# Backend production readiness — Pride Haven Staff Portal

Scope: this repository (`LowkeyBoss/pride-portal-backend-v1`), **backend only** — the frontend was not modified.

| | |
| --- | --- |
| Deployed backend | https://pride-portal-backend-v1-eta.vercel.app |
| Frontend | https://staff-portal-dev-v1.vercel.app (`NEXT_PUBLIC_API_URL` → the backend, `NEXT_PUBLIC_APP_ENV=production`) |
| Evidence date | 2026-10-01 |
| Application code verified at | `29854ae` on branch `arena/01a0f733-pride-portal-backend-v1`; every later commit adds tests, documentation and workflow changes only (no application code) |

This document claims only what was actually exercised. **"Code is implemented" and "the live deployment is verified" are different things and are kept apart below.**

## Private bootstrap status (2026-12-29)

The feature branch contains a disabled-by-default private browser initialization
planner and Owner workflow. It is **not approved for Production execution** and
does not alter the historical live-deployment evidence below. See
[`docs/bootstrap.md`](./docs/bootstrap.md) for configuration, exact browser
steps, CI verification evidence, residual operational blockers, and the separate
security review. The current revision requires a new exact-SHA PR #10 CI run;
older green runs are not evidence for the revised planner/recovery code. No
live Atlas inventory was performed for this revision, so the reported login
initialization/events remain a code-derived hypothesis rather than a verified
Production finding. Production routes remain disabled until MFA, durable
execution, the revised audit, and explicit rollout approval are complete; no
Production MongoDB, Vercel, or deployment operation is authorized by this
document.

---

## 0. Verdict

**Not declared production-ready.** Several critical items are still unverified on the live deployment:

1. **The deployed build is older than this branch** (it is `main@841b455`; `/api/health` on it has no deployment diagnostics). A live probe run today still shows 9 defects on it (2 critical, 7 hardening — §2.1). All 9 are fixed in this branch and verified in CI, but nothing here is deployed until the pull request is merged and Vercel redeploys.
2. **No authenticated flow has been verified against the live deployment.** No staff credentials were available to me and I did not invent any. The harness that does it is ready (`Live verification` workflow, `LIVE_VERIFY_USERNAME` / `LIVE_VERIFY_PASSWORD` secrets, or `scripts/live-verify.mjs` locally).
3. **Browser behaviour was verified in Chrome only** (real Chrome 154 in CI). Safari, Firefox and Incognito were not tested — and they are known to block third-party cookies, which is what a cross-site `*.vercel.app` ↔ `*.vercel.app` setup relies on (§5, §10).
4. **Discord sign-in is unconfigured and real Cloudinary uploads were never exercised** (external credentials, §5).

Everything the repository itself can prove is proven (§2.2–§2.5). The path to "production-ready" is the runbook in §12: merge → Vercel deploys → run **Live verification** with credentials → no critical failure.

---

## 1. Evidence levels used below

| Tag | Meaning |
| --- | ------- |
| **LIVE** | Observed against the *deployed* backend by `scripts/live-verify.mjs` on a GitHub-hosted runner (the sandbox I worked in cannot reach `*.vercel.app`; GitHub runners can). |
| **CI-HTTP** | Observed over real HTTP against a production build (`next start`) with a real MongoDB 7 replica set, by the same script in `LIVE_E2E` mode. |
| **CI-CHROME** | Observed in a real Chrome browser (Playwright, persistent profile) with the page and API on different *sites*. |
| **CI-TEST** | Automated Vitest tests calling the real route handlers against a real MongoDB replica set. |
| **CODE** | Implemented and reviewed, but not exercised by any of the above. |

---

## 2. VERIFIED

### 2.1 LIVE — the deployed backend, unauthenticated (workflow run `36872280677`, 2026-10-01 13:55 UTC)

43 passed · 9 failed (2 critical, 7 hardening) · 3 skipped · 5 info. (An earlier run at 13:36 UTC, `36869578613`, gave the same failures minus the two header checks that were added afterwards.)

**Passing (relevant to the reported bug and to safety):**

| Check | Result |
| --- | --- |
| `GET /api/health` | 200, `ok: true`, database **connected**, Cloudinary **configured**, Discord unconfigured |
| Preflight `OPTIONS /api/auth/login` from `https://staff-portal-dev-v1.vercel.app` | 2xx with `Access-Control-Allow-Origin` = **that exact origin**, `Allow-Credentials: true`, `Allow-Methods` incl. POST, `Allow-Headers` incl. `Content-Type`, `X-CSRF-Token` |
| `GET /api/auth/session` from that origin | 200 `{ authenticated:false, user:null }` **with ACAO + credentials** |
| `POST /api/auth/login` bad credentials | 401 JSON **with CORS headers** (the browser can read it) |
| 401 on 37 protected GET routes / 14 protected mutations / forged Bearer / forged cookie | all refused, `{ code: "unauthorized" }`, CORS headers present |
| Disallowed origin / `Origin: null` | preflight 403 and **no** CORS headers; cross-site POST refused (403) |
| Never `Access-Control-Allow-Origin: *` together with credentials | held on every response probed |
| Cookies (read off the logout response, which uses the live cookie builder) | `ph_session` HttpOnly, `ph_csrf` JS-readable, **both `Secure; SameSite=None; Path=/`** |
| Provisioning routes: `/api/setup`, `bootstrap`, `init`, `seed`, `register`, `auth/register`, `auth/reset`, `auth/forgot-password`, `debug`, `admin/seed`, `test`, `applications/public` | all **404** |
| Public applications | `GET /api/public/applications` → 200 `{ items: [] }` (no form is open — a legitimate state); every item has `id, slug, title, form[]`; unknown slug → 404 JSON |
| Login input validation | malformed JSON 400; array body 400; missing fields 400; `identifier` instead of `username` 400; NoSQL operator objects 400; oversized body 413 |
| Discord | `GET /api/auth/discord` → honest 501 `not_implemented` |

**Failing on the deployed (old) build — all fixed in this branch, all pending deployment:**

| ID | Live observation | Severity | Fixed by |
| --- | --- | --- | --- |
| B4 | Preflight has no `Vary: Origin` | hardening | `src/lib/http.ts` `preflightResponse` |
| B14 | Unknown `/api/*` path → HTML 404, `ACAO: *` (from Vercel's static layer), no JSON | hardening | catch-all `src/app/api/[...path]/route.ts` + `src/proxy.ts` |
| B15 | …and the body is `<!DOCTYPE html>` instead of `{ error, code }` | hardening | same |
| B16 | Wrong method (405) carries **no** CORS headers → a browser reports a CORS failure | **critical** | `src/proxy.ts` |
| B19 | `/api/auth/session/` (trailing slash) → **308 redirect without CORS headers** | **critical** | `next.config.ts` `skipTrailingSlashRedirect` |
| B20 | Preflight on `/api/auth/login/` → 308 (browsers cannot follow a redirect on a preflight) | (same as B19) | same |
| E2 | `POST /api/auth/login` with a JSON `null` body → **500** | hardening | `readJson` rejects non-object bodies |
| B3.1 | No `X-Content-Type-Options: nosniff` on API responses (`Cache-Control: private, no-store`, `Vary: Origin`, HSTS, `X-Request-Id` are present; no `X-Powered-By`) | hardening | `next.config.ts` API security headers |
| B3.2 | No `X-Frame-Options: DENY` / CSP `default-src 'none'` on API responses | hardening | same |

### 2.2 CI-HTTP — production build + real MongoDB replica set (**88 passed, 0 failed**, 1 skipped, 8 info)

The entire authenticated lifecycle over real HTTP with the frontend's `Origin`, a cookie jar and the CSRF header: seeded owner holds a temporary password → portal APIs refused with `403 password_change_required` → password rotated → old session dead → re-login → session/permissions → authorised reads → CSRF refusals (missing, wrong, foreign origin) → a settings write that **persists and re-reads** (and does not reset other sections) → renew (never extends the absolute lifetime) → logout → replay of the old cookies **and** old Bearer token refused. Plus: login rate limit (429 with `Retry-After`, JSON body, CORS headers), the CSRF token restored from `GET /api/auth/session`, a re-issued CSRF cookie, `remember:false` session cookies, and the response-hardening headers (`nosniff`, `X-Frame-Options`, CSP, HSTS, no `X-Powered-By`, `X-Request-Id`, `Vary: Origin`) on a production build.

### 2.3 CI-CHROME — real Chrome, page on one site, API on another (**34 passed, 0 failed**, 1 info)

Chrome 154, persistent profile, page `http://localhost:4000` (allow-listed) calling the API on `http://127.0.0.1:3000` (a different *site*), `COOKIE_SAMESITE=none`:

- logged-out session probe readable; login preflight succeeds and the 401 body is readable; unknown route / wrong method surface as **readable JSON 404 / 405** (they used to look like CORS errors); trailing-slash URL served without redirect;
- **Chrome accepted and replayed the cross-site cookies** (`ph_session` HttpOnly+Secure+SameSite=None, `ph_csrf` JS-readable — read from Chrome's own cookie jar);
- temporary-password gate, CSRF refusals, password rotation, `remember:true` (persistent cookie ≤ 12 h) vs `remember:false` (browser-session cookie);
- **page reload**: session still recognised, CSRF token recovered from `GET /api/auth/session`, authorises a mutation, renew works;
- **hostile origin** (`http://localhost:4001`, not allow-listed): cannot read the session response, its JSON login dies at the preflight, a "simple" cross-site logout is refused **server-side** (the victim's session survives), a mutation with a valid CSRF token is blocked, the victim's data is unchanged;
- logout removes both cookies from Chrome.

Observed and documented (not a bug): a `//api/...` URL — i.e. a base URL with a trailing slash — is answered by Next.js itself with a 308 *before* any application code runs, and Chrome reports it as a failed (CORS-looking) fetch. It cannot be fixed server-side; see §6.

### 2.4 CI-TEST — `npm test`: **208 tests in 16 files, all passed, 0 skipped** (final CI run; the branch head was at 138 when this session started)

All against a real MongoDB 7 replica set; nothing skipped.

| Area | What is asserted |
| --- | --- |
| CORS | exact-origin echo, credentials, methods/headers, `Vary`, `null`/wildcard never trusted, preflight on **every** route (allowed → 204, otherwise 403 + no headers), proxy adds headers to framework responses, env parsing (commas/semicolons/quotes/paths/trailing slashes) |
| Route inventory | the exact route table and the exact HTTP methods each route exports; no `setup/seed/register/reset/debug` style route exists |
| Authentication | login/session/renew/logout, Bearer, replay after logout, password change revokes other sessions, bad password / unknown user / inactive account, NoSQL-injection payloads, `remember` |
| Sessions | idle timeout (45 min), absolute lifetime (12 h) never extended by renew, revoked session, token-version bump, archived account, tampered/forged tokens |
| CSRF | missing / wrong / foreign-origin refusals; token restored from the session response; fresh cookie issued when missing |
| Authorization | **per-rank permission matrix** — 26 read and 28 mutation handlers × 5 ranks (270 requests): allowed or exactly `403 forbidden`, expectations derived from `BASELINE_PERMISSIONS`; rank ceilings; owner-only permissions can never be delegated; overrides (allow/deny) take effect; impersonation read-only |
| Cross-user access | records / staff-records / evaluations / training / activity / requests / notifications are "mine" unless the caller holds the management permission; foreign profile links are 404 |
| Hierarchy | nobody files records or evaluations about staff at or above their rank (including themselves) |
| Persistence | write → re-read for requests, notifications, announcements, calendar, training, profile links, staff profiles, staff history, evaluation schedules, documents + collaborators + revisions, teams, bookmarks, backgrounds, changelogs, suggestions + votes, applications + public submissions + review, application privacy, settings, permission overrides |
| Error contract | 400 (malformed JSON / non-object / bad fields), 401, 403, 404, 409 (duplicates, double vote), 413, 423, 429 — every one `{ error, code }`, CORS-readable, no internals; 500 is opaque with a `requestId` |
| Validation | opaque JSON settings are bounded and operator-free; score keys cannot be `$…`; malformed cursors are 400; mass-assignment fields ignored |
| Referential integrity | no bookmarks on missing/invisible documents, no team lead / permission override pointing at a missing account |

### 2.5 Dependencies and repository hygiene

- `npm audit --omit=dev`: **0 vulnerabilities**. (`next` 16.2.6 carried 12 advisories — 3 critical RCE ones plus a Proxy-bypass and cache-confusion ones — and its transitive `postcss`/`sharp`; upgraded to 16.3.8, same major.)
- Secret scan over the whole git history: no `.env`, no credentials, no private keys, no tokens. Only obvious test secrets inside tests.
- Pattern sweep (TODO/FIXME, mock/demo/fake, hard-coded credentials, localhost, wildcard CORS, `localStorage`, 501s): clean. The only fixtures are the guarded `seed:test` script (refuses without `TEST_MONGODB_URI`, a `test`-named database and `NODE_ENV≠production`; asserted by tests). `localhost:3000` is added to CORS only outside production.

---

## 3. IMPLEMENTED BUT NOT LIVE-VERIFIED

Each item is CI-verified (§2.2–2.4) but **not deployed**, so not LIVE-verified:

| Change | Why it matters |
| --- | --- |
| `src/proxy.ts` — CORS headers on **every** `/api/*` response, including Next's own 404/405 | Without it, a 404/405 reaches Chrome with no ACAO and looks like a CORS failure |
| `src/app/api/[...path]/route.ts` — JSON `404 not_found` for unknown paths | The frontend gets `{ error, code }`, not an HTML page |
| `next.config.ts` — `skipTrailingSlashRedirect`, API security headers | A 308 on `/api/x/` carries no CORS headers and kills a preflight |
| `Vary: Origin, Access-Control-Request-*` on preflights | Shared caches must not reuse one origin's answer for another |
| `GET /api/auth/session` returns `csrfToken` (and re-issues a missing CSRF cookie) | A cross-site SPA cannot read the backend's `ph_csrf` cookie; without this every mutation after a page reload is a 403 |
| Honest `remember` (false → browser-session cookies, preserved by renew / CSRF re-issue) | The frontend sends it; before, it was silently ignored |
| Backend-enforced `mustChangePassword` (`403 password_change_required`) | The frontend was the only gate |
| Own-versus-all scoping of `/api/records` and `/api/staff-records` | Every rank could read every colleague's warnings |
| Hierarchy on creating records and evaluations | A senior mod could file a final warning against an admin, or evaluate (and reset the review schedule of) themselves |
| Request `resolutionNote` is managers-only | A requester could write the official answer on their own request |
| Notification producers (7 kinds) | `GET /api/notifications` could never return anything: no code path created a notification |
| Bounded, operator-free application `privacy` object; `scores` keys; malformed cursor → 400; duplicate-key race → 409 | Validation gaps found by review and by the new tests |
| Orphan-reference checks (bookmarks, team lead, per-user permission override) | No rows pointing at nothing |
| `/api/health`: deployment/cookie/CORS diagnostics (counts and booleans only, **not** the origin list), `?origin=` check | Lets anyone confirm what a *deployed* build accepts without dashboard access |
| Non-silent failures: activity/notification writes, idle-timer touch, transaction fallback are logged | The brief forbids swallowed errors |
| Security headers on `/api/*` (`nosniff`, `X-Frame-Options`, CSP, `Referrer-Policy`, HSTS) | **LIVE B3.1/B3.2 show them missing on the old build** |
| `next` 16.3.8 | Clears the critical advisories |

---

## 4. NOT IMPLEMENTED

By design (kept unavailable on purpose — all return 404 and are asserted):

- Password recovery: **no** forgot-password, reset, or self-registration endpoint. Recovery is manual (an owner/admin creates a replacement account, or an operator edits the database).
- Any unauthenticated way to create an Owner/Admin. The offline `npm run seed` script remains guarded. The private bootstrap API routes return 404 by default and, when separately enabled, require target approval, MFA, origin checks, durable recovery, and a separate execution switch; they are not public registration or admin-created Owner endpoints.

Gaps (real, not hidden):

- **Multi-factor authentication**; password policy is length-only (≥ 12 characters), no breach-list check.
- **Admin-initiated password reset** (the integration doc previously implied one).
- **Backgrounds**: only list + create — no archive/delete/unshare endpoint.
- **Evaluation templates**: read-only (`GET /api/evaluations/templates`); they cannot be created or edited through the API, and `templateId` on an evaluation is not validated.
- **Announcement `audience`** is stored but never enforced (every staff member sees every published announcement).
- **Notifications**: produced for 7 event kinds only (request decision, commendation, warning, evaluation completed, training assigned, rank change, standing change); none for announcements or other events; `href` is always `null` (the backend does not know frontend routes); the per-user `settings.notifications` preferences are stored but not consulted.
- **Staff-linked application submissions**: `GET /api/staff/[id]/applications` reads `applicationSubmissions` by `staffId`, but nothing ever sets `staffId` (public submissions are anonymous), so it is always empty for API-created data.
- Account archiving/deletion endpoint and data export; audit-log export.
- Staff `username` charset is not restricted (length 3–40 only).

---

## 5. BLOCKED BY EXTERNAL DEPENDENCY

| Item | Blocked by | What unblocks it |
| --- | --- | --- |
| **Authenticated live verification** | No production credentials (and none were invented) | Add repository secrets `LIVE_VERIFY_USERNAME` / `LIVE_VERIFY_PASSWORD` (a normal, non-owner account whose password is **not** temporary), then run **Actions → Live verification** (tick *mutate* for the reversible settings round-trip) |
| **Deploying this branch** | A maintainer merging the PR; Vercel refuses to build agent-authored commits ("GitHub couldn't verify an account for commit …" on PR #4) | Merge with a **merge commit** by your own account (as PRs #1–#4 were) |
| **Vercel dashboard audit** (env values per Production/Preview/Development, region, deployment protection, domains) | No dashboard access; the sandbox cannot even reach `*.vercel.app` | Inferred from behaviour only (§11); confirm in the dashboard |
| **Discord sign-in** | `DISCORD_CLIENT_ID/SECRET/REDIRECT_URI` not set → honest `501 not_implemented` (**LIVE**) | Create the Discord application, set the vars, redeploy |
| **Real Cloudinary upload** | Health reports `media: configured` (**LIVE**) but a real signed upload needs an authenticated session + Cloudinary round trip | Run the 3-step flow once with credentials (see integration doc §6) |
| **Safari / Firefox / Incognito** | Not available in CI; known to block third-party cookies | Test manually, or move both apps under one registrable domain (§10) |
| **Real MongoDB Atlas** behaviour (latency, index builds on production data) | No `MONGODB_URI`; CI uses a MongoDB 7 replica set | Observed by the live health probe (connected) and the authenticated live run |

---

## 6. The reported CORS failure — what was found

**Symptom:** Chrome blocks `GET /api/auth/session` and `POST /api/auth/login` (including the preflight) because `Access-Control-Allow-Origin` is missing.

**What the live evidence shows (today, unauthenticated):** for `Origin: https://staff-portal-dev-v1.vercel.app` the deployed backend answers the preflight and the session probe **correctly** — exact-origin ACAO, `Allow-Credentials: true`, correct `Allow-Methods/Headers`, `Secure; SameSite=None` cookies (§2.1). So on the canonical URLs the failure is **not reproducible now**, and the handler-level CORS logic is not at fault. The deployed `CORS_ORIGINS` and `COOKIE_SAMESITE` are configured correctly **today**.

**Ways a browser can still see "no ACAO" while that holds — each reproduced:**

| # | Cause | Status |
| --- | --- | --- |
| 1 | Origin not in `CORS_ORIGINS`, or the variable was changed in Vercel but the project **not redeployed** (an env change only reaches *new* deployments). Responses then carry no CORS headers by design (fail closed). | **Most probable original cause**; cannot be re-observed retroactively. `GET /api/health?origin=<frontend>` now answers "is this origin accepted by the deployed build?" without a browser. |
| 2 | A `308` redirect: `/api/x/` (trailing slash) — **LIVE B19/B20** — carries no CORS headers and a preflight cannot follow a redirect. | Fixed (`skipTrailingSlashRedirect`); CI + Chrome verified; deploy pending. |
| 3 | A `//api/...` URL, i.e. **`NEXT_PUBLIC_API_URL` ending in `/`**: Next.js itself answers `308` before application code — **LIVE B21**, **CI-CHROME K6**. | **Cannot be fixed server-side.** Frontend *configuration*: no trailing slash in `NEXT_PUBLIC_API_URL` (documented in the contract §1). |
| 4 | A path/method the API does not have: Next's own 404/405 had no CORS headers — **LIVE B14/B16**. | Fixed (`proxy.ts` + catch-all); CI + Chrome verified; deploy pending. |
| 5 | A 5xx. | Errors raised inside handlers carry CORS headers (unit-tested: an unexpected exception is an opaque 500 *with* CORS headers). A 5xx generated by the framework itself gets the same headers from `proxy.ts`, but that path was not separately exercised. |

**How to tell which one you hit:** open the failing request in Chrome's Network tab — status `308` → items 2/3 (URL hygiene); `404/405` → item 4; `200/204/401/403` **without** `Access-Control-Allow-Origin` → item 1 (check `CORS_ORIGINS` and redeploy).

**Second hazard once CORS works:** cross-site cookies need `COOKIE_SAMESITE=none` — set correctly in production today (**LIVE B2.5**).

---

## 7. What changed in this branch (4 earlier commits + this session)

| Commit | Summary |
| --- | --- |
| `bcb31b1` | CI: lint, typecheck, tests against a MongoDB replica set, build |
| `108638e` | CORS hardening (origin parsing, proxy, JSON 404), health diagnostics, `mustChangePassword` gate, validation fixes, test harness |
| `14f5172` | Verification harness, E2E + live-verify workflows, unit tests |
| `c834d60` | No redirects for trailing-slash API URLs; cookie-mode + URL-hygiene probes |
| this session | Session CSRF restore, honest `remember`, own-vs-all scoping + hierarchy, request note guard, notification producers, validation fixes (privacy, scores, cursors, duplicate keys), orphan checks, health no longer publishes the origin list, **`next` 16.3.8**, expiry/revocation tests, per-rank permission matrix, resource-level persistence tests, real-Chrome E2E, docs |

---

## 8. Behaviour changes the frontend team should know about

None requires a frontend change to keep working; each is additive or tightens something that was a defect.

| Change | Frontend impact |
| --- | --- |
| `GET /api/auth/session` now contains `csrfToken` (null for Bearer) | **Use it to restore the CSRF token after a reload.** Nothing breaks if ignored. |
| `remember:false` → browser-session cookies | A "remember me" checkbox now means what it says. Absent/`true` is unchanged. |
| `403 password_change_required` on every portal API while the password is temporary | Show the change-password screen (the session probe already reports `mustChangePassword`). |
| Without `view:records_private`, `/api/records` and `/api/staff-records` return **only your own** records; `?staffId=<someone else>` is `403` | A profile page that lists *other people's* warnings will get a 403 for junior/moderator viewers. This is deliberate: warnings are disciplinary data. |
| Records/evaluations can only be created about staff you outrank (`403` otherwise, `404` unknown id) | UI should hide the action for equal/higher ranks. |
| `PATCH /api/requests` with `resolutionNote` on your **own** request → `403` | Only show the note field to managers acting on others' requests. |
| `GET /api/notifications` now returns real items | Render `kind`/`title`/`body`; `href` is always `null`. |
| Malformed `cursor` → `400` (was: silently the first page) | Never fabricate or edit cursors. |
| `/api/health` no longer lists the allowed origins | Use `?origin=` to test one. |
| Unknown paths/wrong methods return JSON with CORS headers | Handle `404`/`405` like any other error. |

---

## 9. Endpoint inventory

Generated from the route sources (63 route files, 129 handlers). *Access* is the permission checked in the handler; "any session" means authentication only; some routes add finer rules inside the handler (own-versus-all, hierarchy, creator-or-manager) — see `FRONTEND_BACKEND_INTEGRATION.md` §5 for bodies, queries and result shapes. **CSRF** `yes` = cookie-authenticated mutations require `X-CSRF-Token` plus an allowed `Origin`; `origin-only` = login/logout check the `Origin` but not the token (so a stale cookie can never lock a user out).

Status: **REAL** = reads/writes MongoDB with server-side authorization — no mock, demo or sample data anywhere in the API surface. **PARTIAL** = works but incomplete (§4). **BLOCKED** = needs external configuration (§5). There are **no DEMO endpoints** and **no NOT-IMPLEMENTED stubs** in the route table.

Verified by: **U** route inventory + unauthenticated refusal tests · **L** live unauthenticated 401 probe · **M** per-rank permission matrix · **D** data / persistence / behaviour tests · **E** CI-HTTP end-to-end · **B** real Chrome.

| Route | Methods | Access | CSRF | Status | Verified by |
| ----- | ------- | ------ | ---- | ------ | ----------- |
| `/api/[...path]` | GET, POST, PUT, PATCH, DELETE | public | - | REAL (JSON 404 contract) | U |
| `/api/admin/login-history` | GET | `view:login_history` | - | REAL | U L M D |
| `/api/admin/sessions` | GET, POST | `view:admin_sessions`, `manage:admin_sessions` | yes | REAL | U L M D |
| `/api/analytics` | GET | `view:analytics` | - | REAL | U L M D |
| `/api/announcements/[id]/read` | POST | `view:announcements` | yes | REAL | U D |
| `/api/announcements/[id]` | PATCH, DELETE | `manage:announcements`, `delete:announcements` | yes | REAL | U M D |
| `/api/announcements` | GET, POST | `view:announcements`, `create:announcements` | yes | REAL (audience is informational, not enforced) | U L M D |
| `/api/applications/privacy` | GET, PUT | `view:applications`, `manage:application_privacy` | yes | REAL | U M D |
| `/api/applications` | GET, POST, PATCH | `view:applications`, `manage:applications` | yes | REAL | U L M D |
| `/api/applications/submissions` | GET, PATCH | `view:application_submissions`, `manage:application_submissions` | yes | REAL | U L M D |
| `/api/audit` | GET | `view:audit` | - | REAL | U L M D |
| `/api/auth/discord/callback` | GET | public | - | BLOCKED (501 until DISCORD_* set) | U |
| `/api/auth/discord` | GET | public | - | BLOCKED (501 until DISCORD_* set) | U E |
| `/api/auth/impersonation` | POST, DELETE | `use:impersonation`, `use:master_impersonation` | yes | REAL | U L D |
| `/api/auth/login-history` | GET | any session | - | REAL | U L D |
| `/api/auth/login` | POST | public | origin-only | REAL | U D E B |
| `/api/auth/logout` | POST | optional session | origin-only | REAL | U D E B |
| `/api/auth/password` | POST | any session | yes | REAL | U L D E B |
| `/api/auth/session/renew` | POST | any session | yes | REAL | U L D E B |
| `/api/auth/session` | GET | optional session | - | REAL | U D E B |
| `/api/auth/sessions` | GET, POST, PATCH, DELETE | any session | yes | REAL | U L D |
| `/api/backgrounds` | GET, POST | `view:backgrounds`, `upload:media`, `manage:backgrounds` | yes | PARTIAL (list + create; no archive/delete) | U L M D |
| `/api/calendar-events` | GET, POST, PATCH, DELETE | `view:calendar`, `create:calendar`, `manage:calendar`, `delete:calendar` | yes | REAL | U L M D |
| `/api/changelogs` | GET, POST, PATCH, DELETE | `view:changelog`, `create:changelog`, `manage:changelog`, `delete:changelog` | yes | REAL | U L M D |
| `/api/commendations/[id]` | DELETE | `manage:commendations` | yes | REAL | U D |
| `/api/commendations` | GET, POST | `view:commendations`, `create:commendations` | yes | REAL | U L M D |
| `/api/dashboard/summary` | GET | `view:dashboard` | - | REAL (panels degrade independently, flagged ok:false) | U L M D |
| `/api/documents/bookmarks` | GET, POST | `view:documents` | yes | REAL | U L D |
| `/api/documents/collaborators` | POST, PATCH, DELETE | `manage:document_collaborators` | yes | REAL | U D |
| `/api/documents/order` | PATCH | `manage:document_order` | yes | REAL | U D |
| `/api/documents/revisions` | GET, POST | `view:document_revisions`, `restore:document_revisions` | yes | REAL | U D |
| `/api/documents` | GET, POST, PATCH, DELETE | `view:documents`, `create:documents`, `publish:documents`, `delete:documents` | yes | REAL | U L M D |
| `/api/evaluation-schedules` | GET, POST, PATCH | `view:evaluation_schedules`, `manage:evaluation_schedules` | yes | REAL | U L M D |
| `/api/evaluations` | GET, POST | `view:evaluations`, `create:evaluations` | yes | REAL | U L M D |
| `/api/evaluations/templates` | GET | `view:evaluations` | - | PARTIAL (read-only; templates cannot be managed via the API) | U L D |
| `/api/health` | GET | public | - | REAL | U D E |
| `/api/media/sign` | POST | `upload:media` | yes | REAL (needs CLOUDINARY_*; configured live) | U L D |
| `/api/notifications` | GET, PATCH | `view:notifications`, `manage:notifications` | yes | PARTIAL (producers for 7 event kinds only; href always null) | U L M D |
| `/api/permissions/effective` | GET | `view:permissions` | - | REAL | U L D |
| `/api/permissions` | GET, PUT, DELETE | `view:permissions`, `manage:permissions` | yes | REAL | U L M D |
| `/api/permissions/targets` | GET | `view:permissions` | - | REAL | U L M D |
| `/api/profile-links` | GET, POST, PATCH, DELETE | `view:profile_links`, `manage:profile_links` | yes | REAL | U L D |
| `/api/public/applications` | GET, POST | public | - | REAL | U D E |
| `/api/records` | GET, POST, PATCH | `view:records`, `create:records`, `manage:records` | yes | REAL | U L M D |
| `/api/requests` | GET, POST, PATCH | `view:requests`, `create:requests`, `manage:requests` | yes | REAL | U L M D |
| `/api/search` | GET | `view:search` | - | REAL | U L D |
| `/api/settings` | GET, PUT | `view:settings`, `manage:own_profile` | yes | REAL | U L M D E B |
| `/api/staff-records` | GET, POST, PATCH, DELETE | `view:records`, `create:records`, `manage:records`, `delete:records` | yes | REAL | U L M D |
| `/api/staff/[id]/applications` | GET | `view:application_submissions` | - | PARTIAL (reads real rows, but nothing sets staffId on a submission) | U L |
| `/api/staff/[id]` | GET, PATCH | `view:staff`, `manage:own_profile`, `manage:other_profiles` | yes | REAL | U L D |
| `/api/staff/activity` | GET | `view:staff_activity` | - | REAL | U L M D |
| `/api/staff/administration` | PATCH | `manage:staff`, `manage:staff_rank`, `manage:staff_standing`, `manage:staff_status`, `manage:staff_termination` | yes | REAL | U L M D |
| `/api/staff/history` | GET, POST, PATCH, DELETE | `view:staff_history`, `manage:staff_history` | yes | REAL | U L D |
| `/api/staff` | GET, POST | `view:staff`, `create:staff` | yes | REAL | U L M D B |
| `/api/suggestions/[id]/vote` | POST, DELETE | `vote:suggestions` | yes | REAL | U D |
| `/api/suggestions` | GET, POST, PATCH | `view:suggestions`, `create:suggestions`, `manage:suggestions` | yes | REAL | U L M D |
| `/api/teams/[id]/bulletins` | GET, POST | `view:team_bulletins`, `manage:team_bulletins` | yes | REAL | U D |
| `/api/teams/[id]/members` | GET, POST, DELETE | `view:teams`, `manage:team_members` | yes | REAL | U M D |
| `/api/teams/[id]` | PATCH, DELETE | `manage:teams` | yes | REAL | U M D |
| `/api/teams` | GET, POST | `view:teams`, `manage:teams` | yes | REAL | U L M D |
| `/api/training/assignments` | GET, POST | `view:training`, `view:training_all`, `assign:training` | yes | REAL | U L M D |
| `/api/training/catalog` | GET, POST, PATCH, DELETE | `view:training`, `manage:training_catalog` | yes | REAL | U L M D |
| `/api/training` | GET, POST | `view:training`, `view:training_all`, `complete:training`, `manage:training` | yes | REAL | U L D |

---

## 10. Security review

**Fixed in this branch** (details in §3): framework-level responses without CORS; redirects without CORS; 500 on `null` body; CSRF token unrecoverable after reload; cross-user record exposure; hierarchy bypass on records/evaluations; requester-writable `resolutionNote`; unbounded opaque `privacy`; operator-shaped `scores` keys; silent first-page on bad cursors; duplicate-key races as 500; public listing of the CORS allow-list; critical `next` advisories; swallowed errors.

**Accepted trade-offs (documented, not defects):**

| Topic | Note |
| --- | --- |
| Per-username login lockout | 8 failed attempts / 10 min per username (plus 20 / 10 min per IP). It stops distributed guessing but also lets an attacker who knows a username keep that account out for 10-minute windows. Mitigation if it matters: a Vercel WAF rule, or keying the bucket on (IP, username) plus a higher global cap. |
| `accessToken` in login/renew bodies | Intended for non-browser clients. A browser SPA that stores it defeats the HttpOnly cookie (XSS could then exfiltrate it). If the frontend never uses it, it can be made opt-in later. |
| `clientIp` trusts the first `X-Forwarded-For` entry | Correct on Vercel (the platform overwrites the header). Behind any other proxy, make it overwrite the header or rate limits become spoofable. |
| Third-party cookies | `vercel.app` is a public suffix, so the two projects are cross-site. Chrome (normal profile) works (**CI-CHROME**); Safari, Firefox strict mode and Incognito block such cookies. **Recommended**: put both apps under one registrable domain (`app.example.com` + `api.example.com`), leave `COOKIE_SAMESITE` unset, and cookies become first-party everywhere. |
| Fixed-window rate limits | Up to 2× the limit across a window boundary; counters live in MongoDB (extra writes per attempt). |
| Audit/activity/notification write failures | Logged (structured), never block the action that already succeeded. |
| `withTransaction` on a standalone MongoDB | Runs without a transaction and logs `transactions_unavailable` once; Atlas never takes this path. |
| Search | Regex scans without a text index, rate-limited to 60/min per user; fine at staff-portal scale. |
| Test fixtures | `seed:test` uses one fixed *fictional* password; guarded so it cannot run against production. |
| No MFA | See §4. |

---

## 11. Vercel and environment audit

Not directly auditable (no dashboard access); inferred from behaviour and from the repository.

| Item | Finding |
| --- | --- |
| Repository config | No `vercel.json` (defaults: Node runtime, one region, default function timeout). Routes are `force-dynamic`; nothing relies on build-time env. |
| Production env (inferred, **LIVE**) | `MONGODB_URI` ✔ (database connected), `AUTH_SECRET` ✔ (login works), `CORS_ORIGINS` includes the frontend ✔, `COOKIE_SAMESITE=none` ✔, `CLOUDINARY_*` ✔ (media configured), `DISCORD_*` ✘ (501). |
| After changing a variable | **Redeploy.** `GET /api/health?origin=…` on the new build proves what it sees. |
| Preview / Development | Use a *separate* database and `AUTH_SECRET`; list the preview frontend origin in `CORS_ORIGINS` (matching is exact — no wildcards by design), or leave previews API-isolated. Preview deployments may sit behind Vercel Deployment Protection (a 401 HTML page without CORS headers). |
| Region | Place the function region next to the Atlas cluster (default is `iad1`) to keep per-request round trips short. |
| Frontend variable | The contract now names the real one, `NEXT_PUBLIC_API_URL` (docs used to say `NEXT_PUBLIC_API_BASE_URL`), and requires no trailing slash. |
| Secrets in `NEXT_PUBLIC_*` | None exist in the backend; none are needed. |

---

## 12. Runbook

1. **Merge the pull request** with a *merge commit* from your own GitHub account (Vercel blocks agent-authored commits).
2. Wait for the **Production** deployment. `GET https://<backend>/api/health` should now show `deployment.commit`, `cors.configuredOrigins ≥ 1`, `cookies.sameSite: "none"`; `GET /api/health?origin=https://staff-portal-dev-v1.vercel.app` → `cors.originAllowed: true`.
3. **Actions → Live verification** runs by itself right after each successful Production deployment (and can be started by hand with *Run workflow*; defaults are the production URLs). Expect **0 failures** — the 9 failures in §2.1 should be gone, including the `B3.*` header checks.
4. Add the repository secrets `LIVE_VERIFY_USERNAME` / `LIVE_VERIFY_PASSWORD` (normal account, non-temporary password) and re-run with *mutate* ticked: that adds the live login → session → CSRF → write → re-read → renew → logout → replay sequence.
5. In the **frontend** project check `NEXT_PUBLIC_API_URL` has **no trailing slash**.
6. Test the real frontend once in Chrome, once in Safari/Firefox. If Safari/Firefox lose the session, move both apps under one domain (§10).
7. Optional: set up Discord (§5) and run one real Cloudinary upload.

---

## 13. Production checklist

Legend: ✅ verified (tag) · 🟡 implemented, not live-verified · ⛔ not implemented · ⚪ blocked externally.

| # | Item | Status |
| --- | --- | --- |
| 1 | Allowed origin gets exact ACAO + `ACAC: true` on session/login/preflight | ✅ LIVE · CI-HTTP · CI-CHROME |
| 2 | `Vary: Origin` on CORS responses | 🟡 CI (LIVE B4 fails on the old build) |
| 3 | Never `*` with credentials | ✅ LIVE · CI |
| 4 | Disallowed / `null` origin fails closed | ✅ LIVE · CI-CHROME |
| 5 | Error responses (401/403/404/405/429/5xx) are CORS-readable | ✅ LIVE for 401 · 🟡 CI for 404/405/429/5xx |
| 6 | No redirects on API URLs (trailing slash) | 🟡 CI · CI-CHROME (LIVE B19/B20 fail on the old build); `//api` is a frontend-config item |
| 7 | Login contract `username` / `password` / `remember` | ✅ CI-TEST · CI-CHROME (`remember` honoured) |
| 8 | Cookie attributes `HttpOnly` / `Secure` / `SameSite=None` / `Path=/` | ✅ LIVE · CI-CHROME |
| 9 | Session lifecycle: renew, logout revocation, replay refused | ✅ CI-HTTP · CI-TEST — ⚪ LIVE needs credentials |
| 10 | Idle / absolute expiry, token-version, disabled & archived accounts | ✅ CI-TEST |
| 11 | CSRF enforcement and recovery after reload | ✅ CI-HTTP · CI-CHROME — ⚪ LIVE needs credentials |
| 12 | Forced password change enforced by the backend | ✅ CI-HTTP · CI-CHROME |
| 13 | Rate limiting: login | ✅ CI-HTTP · CI-TEST |
| 14 | Rate limiting: public forms, password change, search, media signing | 🟡 CODE (limits asserted by reading; only the limiter itself and login are exercised) |
| 15 | Rank permission matrix per endpoint (5 ranks) | ✅ CI-TEST |
| 16 | Cross-user data scoping (IDOR) | ✅ CI-TEST |
| 17 | Hierarchy / escalation: ceilings, owner-only, no way to mint an Owner/Admin unauthenticated | ✅ CI-TEST · LIVE (provisioning routes 404) |
| 18 | Impersonation rules | ✅ CI-TEST |
| 19 | Every mutation persists (write → re-read) | ✅ CI-TEST — ⚪ LIVE needs credentials |
| 20 | No mock / demo / sample data in production paths | ✅ code sweep · test-guard tests |
| 21 | Validation and the error contract (400/401/403/404/409/413/429/500) | ✅ CI-TEST |
| 22 | Public applications contract (`{ items, nextCursor }`, empty = closed) | ✅ LIVE · CI-TEST |
| 23 | Secrets absent from repo and history | ✅ scan |
| 24 | Dependency vulnerabilities | ✅ 0 (`npm audit --omit=dev`) — 🟡 deployment pending |
| 25 | Security headers / no fingerprint on API responses | ✅ CI-HTTP (all `B3.*` pass on a production build) · LIVE shows `nosniff`/`X-Frame-Options`/CSP **missing on the old build** → 🟡 deploy pending |
| 26 | Errors leak no internals | ✅ CI-TEST |
| 27 | Provisioning routes absent | ✅ LIVE · CI-TEST |
| 28 | Every env var documented (`.env.example`) | ✅ |
| 29 | Vercel env scoping / region / protection | ⚪ no dashboard access |
| 30 | CI: lint · typecheck · tests · build · E2E · real-browser | ✅ |
| 31 | Live-verification harness ready for credentials | ✅ (workflow + script; also runs automatically after every successful Production deployment; awaiting secrets for the authenticated part) |
| 32 | Discord OAuth | ⚪ not configured (honest 501) |
| 33 | Real Cloudinary upload | ⚪ needs credentials |
| 34 | Safari / Firefox / Incognito | ⚪ not tested; expected to block third-party cookies in the current topology |
| 35 | MFA, password recovery | ⛔ (recovery deliberately absent) |

**Critical items not yet verified live:** 9, 11, 19 (need credentials), and 2, 5, 6, 25 (need the deployment). That is why the verdict in §0 is "not yet".

