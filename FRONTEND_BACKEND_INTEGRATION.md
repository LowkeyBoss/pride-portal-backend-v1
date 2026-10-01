# Frontend ↔ Backend Integration Contract

**Backend:** separate Vercel deployment exposing `https://<backend-domain>/api/*`.
**Frontend needs only one value:** the backend base URL
(`NEXT_PUBLIC_API_URL=https://<backend-domain>` — **no trailing slash**, see §1).
The frontend must NEVER hold `MONGODB_URI`, `CLOUDINARY_API_SECRET`,
`AUTH_SECRET`, or any other backend secret.

---

## 1. Base URL & request setup

```ts
const API = process.env.NEXT_PUBLIC_API_URL; // e.g. https://pride-portal-backend-v1-eta.vercel.app
```

> **URL hygiene (a frequent cause of "blocked by CORS" in Chrome).** Build URLs
> as `${API}/api/...` with `API` **without** a trailing slash. A request to
> `https://backend//api/auth/session` (double slash) is answered by Next.js with
> a `308` redirect that carries no CORS headers, and browsers refuse to follow
> a redirect on a preflight — the console shows a CORS error although CORS is
> configured correctly. A single trailing slash (`/api/auth/session/`) is
> served directly and is fine. When debugging, open the failing request in the
> Network tab: a `308` means URL hygiene, a response without
> `Access-Control-Allow-Origin` means the origin is not in `CORS_ORIGINS` (or
> the deployment was not redeployed after changing it).

### Browser clients (cookies)

```ts
const res = await fetch(`${API}/api/staff`, {
  method: "GET",
  credentials: "include", // REQUIRED: sends ph_session cookie cross-origin
});
```

- `credentials: "include"` on **every** request (reads and writes).
- Mutations (`POST/PATCH/PUT/DELETE`) must also send the CSRF header:
  `X-CSRF-Token: <csrfToken>` where `csrfToken` comes from the login, renew or
  **session** response body (see §3). The `ph_csrf` cookie belongs to the
  *backend's* domain, so JavaScript on a frontend served from another site
  **cannot read it** — always take the token from a response body. After a page
  reload call `GET /api/auth/session`: it returns the current `csrfToken`. The
  session cookie (`ph_session`) is HttpOnly.
- The backend origin must be listed in `CORS_ORIGINS`, and production uses
  `COOKIE_SAMESITE=none` so the browser sends cookies cross-site.

### Non-browser clients (native apps, scripts)

Use the `accessToken` returned by login/renew:

```
Authorization: Bearer <accessToken>
```

No CSRF header is required for Bearer requests (no ambient credentials).
Cookies work too if your HTTP client keeps a jar.

---

## 2. Conventions

### Response envelopes

- **Single resource:** the JSON object itself (`200`, `201` on create).
- **Lists:** `{ items: [...], nextCursor: string | null }`.
- **Actions:** `{ ok: true, ... }` plus action-specific fields.

### Errors (all endpoints)

```json
{ "error": "Human readable message", "code": "machine_readable_code" }
```

| Status | `code` | Meaning |
| ------ | ------ | ------- |
| 400 | `bad_request` | Invalid input (message names the field). |
| 401 | `unauthorized` | Not logged in / session expired → redirect to login. |
| 403 | `forbidden` | Logged in but lacking permission / bad CSRF / bad origin. |
| 403 | `password_change_required` | The account still has a temporary password. Every portal API is refused until `POST /api/auth/password` succeeds; only `GET /api/auth/session`, `POST /api/auth/session/renew`, `POST /api/auth/password` and logout work. |
| 404 | `not_found` | Resource missing (or not visible to you). |
| 409 | `conflict` | Duplicate (username/slug/vote) or stale `expectedVersion`. |
| 413 | `payload_too_large` | JSON body exceeds the limit. |
| 423 | `locked` | Account suspended/terminated/disabled. |
| 429 | `rate_limited` | Slow down. `details.retryAfterSeconds` + `Retry-After` header. |
| 500 | `internal_error` | Safe message + `requestId` for support. |
| 501 | `not_implemented` | Optional integration (Discord/Cloudinary) not configured. |
| 503 | `service_unavailable` | Backend misconfigured (e.g. no `MONGODB_URI`) or DB down. |

Every response carries an `X-Request-Id` header for correlating with backend logs.

Unknown `/api/*` paths return the same JSON contract (`404 not_found`), and a
method a route does not support returns `405` — both with CORS headers, so the
browser reports the real status instead of an opaque CORS failure. Unique-value
races (two writers creating the same username/slug) also surface as
`409 conflict`, never `500`.

### Pagination

Cursor endpoints accept `?limit=1..100` (default 50) and `&cursor=<opaque>`,
and return `nextCursor` (`null` when done). Pass `nextCursor` back as `cursor`.
Non-cursor lists return `nextCursor: null` and the full `items` array.
A `cursor` this API did not issue is `400 bad_request` (it is never silently
treated as "page 1"); omit it for the first page.

### IDs, dates, enums

- IDs are opaque strings (`staff_…`, `sess_…`, `doc_…`, …). Never construct or
  parse them; `PH-####` (`staffCode`) is the permanent human identifier.
- Dates serialize as ISO-8601 strings (`createdAt`, `updatedAt`, …).
- Enum values are lowercase snake-case strings; exact values are listed per
  endpoint below. Unknown future values must be rendered defensively.

---

## 3. Authentication flow

### Login — `POST /api/auth/login`

```json
{ "username": "jdoe", "password": "…", "remember": true }
```

`remember` is optional (boolean; default `true`). `true`/absent → persistent
cookies (up to the 12 h absolute lifetime); `false` → *browser-session* cookies
that Chrome discards when it closes (the server-side 12 h/45 min limits apply
either way, and renew/session keep the choice). A non-boolean is `400`. The
field is `username`, not `identifier`.

Success `200`:

```json
{
  "user": { "id": "…", "staffCode": "PH-0007", "username": "jdoe", "displayName": "…",
            "rank": "moderator", "status": "active", "standing": "good", "mustChangePassword": false, … },
  "mustChangePassword": false,
  "csrfToken": "…",
  "absoluteExpiresAt": "2026-09-25T21:00:00.000Z",
  "accessToken": "…",
  "tokenType": "Bearer"
}
```

- Stores `ph_session` (HttpOnly) + `ph_csrf` cookies. Keep `csrfToken` in
  memory for mutation headers (and recover it after a reload from
  `GET /api/auth/session`). Use `accessToken` only for non-browser clients — a
  browser SPA that stored it would defeat the HttpOnly cookie.
- If `mustChangePassword` is true, force the change-password screen first.
- `423 locked` → show "account not active". `429` → show cooldown.

### Current session — `GET /api/auth/session`

Returns `{ authenticated: false, user: null }` (still `200`) when logged out,
otherwise:

```json
{
  "authenticated": true,
  "user": { … },
  "realUser": null | { … },
  "rank": "moderator",
  "permissions": ["complete:training", "create:calendar", …],
  "impersonating": false,
  "impersonationMode": null,
  "mustChangePassword": false,
  "csrfToken": "…",
  "session": {
    "absoluteExpiresAt": "…", "idleExpiresAt": "…",
    "accessTokenTtlMs": 3600000, "idleTimeoutMs": 2700000, "warningMs": 300000
  }
}
```

`csrfToken` is the token to send in `X-CSRF-Token` — the **page-reload
recovery path**: the `ph_csrf` cookie is invisible to JS on another site, so
after a reload this is the only way to learn it. It is `null` for Bearer
clients (no CSRF there). If the browser holds a session cookie but the CSRF
cookie is gone, a fresh one is issued in this response (`Set-Cookie`), so the
very next mutation works. The response is `Cache-Control: no-store` and only an
allow-listed origin can read it.

Call on app boot and after login/logout/impersonation changes. `permissions`
drives UI gating (the backend re-checks everything — hidden buttons are not
security). `realUser` is non-null only while impersonating.

### Renew — `POST /api/auth/session/renew`

Refreshes the access token + idle timer (never extends the 12h absolute
lifetime). Call when `idleExpiresAt - now < warningMs`, or every ~5 minutes
while active. Returns `{ ok, csrfToken, accessToken, tokenType, session }` —
**replace** your stored CSRF/access tokens. Requires cookies; send the current
CSRF header.

### Logout — `POST /api/auth/logout`

Revokes the session server-side and clears cookies. Always call on logout click
(best-effort is fine if offline — also drop local tokens). No CSRF header is
required (a stale CSRF cookie must never trap a user in a session); instead,
requests carrying an `Origin` that is not in `CORS_ORIGINS` are rejected with
403 — always call it from your configured frontend origin, which the browser
sends automatically.

### Passwords

- Self change: `POST /api/auth/password`
  `{ currentPassword, newPassword }` (min 12 chars). Revokes all other
  sessions. Response: `{ ok: true, reauthenticationRequired: true }` —
  re-run login afterwards.
- New accounts (and the seeded owner) hold a **temporary password**
  (`mustChangePassword: true`): the backend itself refuses every portal API
  with `403 password_change_required` until it is changed — the frontend only
  needs to show the change-password screen. Wrong `currentPassword` → `403`.
- Owners/admins cannot see passwords. There is deliberately **no**
  forgot-password / reset / self-registration endpoint: account recovery is
  manual (an owner/admin creates a replacement account, or the database is
  edited by an operator).

### Discord OAuth (optional, if backend configured)

1. Send the user to `GET <API>/api/auth/discord?returnTo=/dashboard`
   (`returnTo` must be a same-frontend relative path).
2. Discord redirects back to the backend, which sets cookies and redirects to
   `<frontend><returnTo>` (or `/login?error=discord_*` on failure:
   `discord_state`, `discord_state_expired`, `discord_exchange`,
   `discord_profile`, `discord_not_linked`).
3. Frontend then calls `GET /api/auth/session` as usual.

Accounts must have a linked Discord ID; otherwise login fails with
`discord_not_linked`.

### My sessions — `GET/PATCH/POST/DELETE /api/auth/sessions`

- `GET` → `{ items: [{ id, current, label, userAgent, ip, trusted, createdAt, lastSeenAt, absoluteExpiresAt, revokedAt, impersonating }] }`
- `PATCH { id, label?, trusted? }` → rename/trust a session.
- `POST {}` → revoke **all other** sessions.
- `DELETE ?id=` → revoke one session.

### My login history — `GET /api/auth/login-history?limit&cursor`

`{ items: [{ id, success, reason, method, userAgent, ip|null, createdAt }] }`
(`ip` is null unless you hold `view:ip_details`.)

### Impersonation

- `POST /api/auth/impersonation { staffId, mode: "read_only"|"master" }`
  (`use:impersonation`; `use:master_impersonation` for master). Targets must be
  strictly lower rank and currently active; archived or suspended/terminated/
  disabled staff are refused with `409`. Response: `{ ok, mode, user }`.
- `DELETE /api/auth/impersonation` → stop (always allowed).
- Effects: `GET /api/auth/session` shows the impersonated `user` + `realUser`;
  read-only mode blocks ALL mutations (`403`) and strips sensitive
  permissions; owner-only permissions are always stripped.

---

## 4. Permissions

`GET /api/auth/session` returns your effective permission strings. Reference:

- `GET /api/permissions` → `{ catalog, ownerOnly, ranks, baseline, overrides }`
- `GET /api/permissions/effective?staffId=` → effective set for you or someone else
- `GET /api/permissions/targets` → `{ ranks, assignableRanks, staff }` (for admin UIs)
- `PUT /api/permissions { scope: "rank"|"user", subject, permission, effect: "allow"|"deny" }` (owner)
- `DELETE /api/permissions?scope&subject&permission` (owner)

Semantics: rank baseline → user/rank overrides → **deny wins** → owner-only
(`manage:permissions`, `manage:admins`, `manage:portal`, `manage:teams`) never
delegated. Owners implicitly hold everything (except while impersonating).

---

## 5. Endpoint reference

All paths are relative to `<API>/api`. Auth column: `auth` = any authenticated
user; otherwise the required permission. Every mutation needs the CSRF header
(cookie clients). Request/response bodies are JSON.

### Health (public)

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/health` | none | `{ ok, service, database: "connected"\|"unconfigured"\|"unavailable", media, auth: { secretConfigured }, discord, cors: { credentials, configuredOrigins, invalidEntries, publicOpen }, cookies: { sameSite, secure, domainScoped }, deployment: { environment, commit, ref }, warnings: [], time }`. `200` only when DB connected, else `503`. Booleans/counts only — never values, never the origin list. `GET /health?origin=https://app.example` adds `cors.checkedOrigin` + `cors.originAllowed`, so an operator can confirm what the *deployed* build recognises. |

### Staff

| Method | Path | Auth | Body / Query → Result |
| ------ | ---- | ---- | --------------------- |
| GET | `/staff` | `view:staff` | `?q&rank&status&includeArchived` → `{ items: [publicStaff…] }` |
| POST | `/staff` | `create:staff` | `{ username, displayName, email?, password(≥12), rank? }` → `201` staff. Rank capped below your own. |
| GET | `/staff/[id]` | `view:staff` | → staff (private/contact fields only if permitted or self) |
| PATCH | `/staff/[id]` | `manage:own_profile` (self) / `manage:other_profiles` + lower rank | `{ displayName?, bio?, pronouns?, timezone?, birthday?(MM-DD), avatarUrl?(Cloudinary), bannerUrl?(Cloudinary), email? }` |
| PATCH | `/staff/administration` | `manage:staff` + specific (`manage:staff_rank` / `manage:staff_standing` / `manage:staff_status` / `manage:staff_termination`) | `{ staffId, rank?, standing?, status?, reason? }`. `reason` required for standing/status. Non-active status revokes sessions. |
| GET | `/staff/history?staffId=` | self or `view:staff_history` | → `{ items: [{ id, kind, fromValue, toValue, reason, occurredAt }] }` |
| POST | `/staff/history` | `manage:staff_history` | `{ staffId, kind, fromValue?, toValue?, reason?, occurredAt? }` → `201` |
| PATCH | `/staff/history` | `manage:staff_history` | `{ id, reason? }` |
| DELETE | `/staff/history?id=` | `manage:staff_history` | soft-delete |
| GET | `/staff/activity?staffId&limit&cursor` | `view:staff_activity` (`view:staff_activity_all` for others) | → `{ items, nextCursor }` |
| GET | `/staff/[id]/applications` | self or `view:application_submissions` | own/all submissions by a staffer |

`rank`: `junior_mod|moderator|senior_mod|admin|owner`.
`status`: `active|suspended|terminated|disabled`.
`standing`: `good|monitoring|probation|final`.

### Records (warnings) & staff records

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/records?staffId=` | `view:records` (own); `view:records_private` for anyone else | staff-visible warnings. Without `view:records_private` the list is **only the caller's own** and `?staffId=<someone else>` is `403`. |
| POST | `/records` | `create:records` + **outrank the target** | `{ staffId, level: "verbal"|"documented"|"final", title, body? }` → `201` (creates paired private record atomically). `403` for a target at or above your rank (including yourself); `404` unknown staff. Notifies the target. |
| PATCH | `/records` | `manage:records` | `{ id, title?, body? }` |
| GET | `/staff-records?staffId=` | `view:records` (own); `view:records_private` for anyone else and for private records | full store; same own-only scoping as `/records` |
| POST | `/staff-records` | `create:records` + **outrank the target** | `{ staffId, type: "note"|"verbal_warning"|"formal_warning"|"final_warning"|"commendation", severity?: "low"|"moderate"|"high", visibility?: "private"|"staff", title, body? }` |
| PATCH | `/staff-records` | `manage:records` | `{ id, title?, body?, severity? }` |
| DELETE | `/staff-records?id=` | `delete:records` | archives + linked pair atomically |

### Evaluations

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/evaluations?staffId=` | `view:evaluations` (`view:evaluations_all` for others) | |
| POST | `/evaluations` | `create:evaluations` + **outrank the target** | `{ staffId, templateId?, period?, status?: "draft"|"completed", score?, scores?: {key:number}, summary? }`. `403` for a target at or above your rank (so nobody evaluates themselves); `404` unknown staff. `completed` rolls the schedule forward, notifies the target, and never changes standing. |
| GET | `/evaluations/templates` | `view:evaluations` | `{ items: [{ id, name, description, criteria:[{key,label,weight}] }] }` |
| GET | `/evaluation-schedules?due=` | `view:evaluation_schedules` | `due=true` → overdue only |
| POST | `/evaluation-schedules` | `manage:evaluation_schedules` | `{ staffId, cadenceDays?(7-365), nextDueAt?, assigneeId? }` (upsert per staff) |
| PATCH | `/evaluation-schedules` | `manage:evaluation_schedules` | `{ id, cadenceDays?, nextDueAt?, assigneeId? }` |

### Training

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/training?staffId=` | `view:training` (`view:training_all` for others) | `{ staffId, items: [{ …assignment, module }], progress: { requiredAssigned, requiredCompleted, percent } }` |
| POST | `/training` | `complete:training` (self) / `manage:training` (others) | `{ moduleId, staffId?, status: "assigned"|"in_progress"|"completed" }` |
| GET | `/training/assignments?staffId=` | `view:training` (`view:training_all` for others) | |
| POST | `/training/assignments` | `assign:training` | `{ staffId|staffIds[], moduleId|moduleIds[], dueAt? }` (≤500 pairs) → `201 { items }` |
| GET | `/training/catalog` | `view:training` | modules |
| POST | `/training/catalog` | `manage:training_catalog` | `{ slug, title, summary?, body?, category?, required?, minutes?, orderIndex? }` |
| PATCH | `/training/catalog` | `manage:training_catalog` | `{ id, … }` |
| DELETE | `/training/catalog?id=` | `manage:training_catalog` | archive |

### Documents

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/documents?slug&category&includeBody` | `view:documents` | `slug` → single doc (or `404`); otherwise `{ items }` (bodies omitted unless `includeBody`). Drafts hidden without `view:documents_drafts` (except own/authored). |
| POST | `/documents` | `create:documents` | `{ slug, title, summary?, body?, category?, orderIndex? }` → `201` draft + revision v1 |
| PATCH | `/documents` | author/collaborator/`manage:documents`; `publish:documents` to publish | `{ id, expectedVersion?, title?, summary?, body?, status?: "draft"|"published", note? }`. `409` on stale version — pass the version you loaded; on conflict, refetch and retry. The version guard is enforced atomically at write time, so concurrent editors can never silently overwrite each other. |
| DELETE | `/documents?id=` | `delete:documents` | archive |
| GET | `/documents/revisions?documentId=` | `view:document_revisions` | newest-first |
| POST | `/documents/revisions` | `restore:document_revisions` + edit rights | `{ documentId, version }` → restores as new version (`201`) |
| POST | `/documents/collaborators` | `manage:document_collaborators` | `{ documentId, staffId, role?: "editor"|"viewer" }` → `201` |
| PATCH | `/documents/collaborators` | `manage:document_collaborators` | `{ documentId, staffId, role }` |
| DELETE | `/documents/collaborators?documentId&staffId` | `manage:document_collaborators` | |
| GET | `/documents/bookmarks` | `view:documents` | your bookmarks |
| POST | `/documents/bookmarks` | `view:documents` | `{ documentId, bookmarked? }` → `{ documentId, bookmarked }` (toggle when omitted). `404` when the document does not exist **or you may not see it** (e.g. someone else's draft). |
| PATCH | `/documents/order` | `manage:document_order` | `{ order: [id…] }` (≤500) |

### Teams & commendations

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/teams?includeArchived=` | `view:teams` | |
| POST | `/teams` | `manage:teams` (owner) | `{ slug, name, description?, color?, leadId? }` — `leadId` must be a real staff id (`404` otherwise); duplicate `slug` → `409`. |
| PATCH | `/teams/[id]` | `manage:teams` | `{ name?, description?, color?, leadId? }` — `leadId: null` clears the lead. |
| DELETE | `/teams/[id]` | `manage:teams` | archive |
| GET | `/teams/[id]/members` | `view:teams` | `{ items: [{ …membership, staff }] }` |
| POST | `/teams/[id]/members` | `manage:team_members` | `{ staffId, role? }` → `201` |
| DELETE | `/teams/[id]/members?staffId=` | `manage:team_members` | |
| GET | `/teams/[id]/bulletins` | `view:team_bulletins` | pinned-first |
| POST | `/teams/[id]/bulletins` | `manage:team_bulletins` | `{ title, body?, pinned? }` |
| GET | `/commendations?staffId=` | `view:commendations` | |
| POST | `/commendations` | `create:commendations` | `{ staffId, teamId?, message }` (no self-commendations) |
| DELETE | `/commendations/[id]` | author or `manage:commendations` | archive |

### Announcements

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/announcements?includeArchived=` | `view:announcements` | `{ items: [{ …announcement, readAt|null }], unreadCount }`. Drafts hidden without `manage:announcements`. |
| POST | `/announcements` | `create:announcements` | `{ title, body?, status?: "draft"|"published", pinned?, audience? }`. `audience` is **informational only** — the backend stores it but does not filter by it: every staff member sees every published announcement. |
| PATCH | `/announcements/[id]` | `manage:announcements` | `{ title?, body?, pinned?, status?: "draft"|"published"|"archived" }` |
| DELETE | `/announcements/[id]` | `delete:announcements` | archive |
| POST | `/announcements/[id]/read` | `view:announcements` | mark read (idempotent) |

### Requests

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/requests?status=` | `view:requests` (`view:requests_all` for others') | |
| POST | `/requests` | `create:requests` | `{ type?: "leave"|"resource"|"access"|"general", title, body? }` |
| PATCH | `/requests` | `manage:requests` (others'); requesters may only `cancelled` / retitle their own | `{ id, status?: "open"|"in_review"|"approved"|"denied"|"cancelled", resolutionNote?, title?(own only) }`. `resolutionNote` is the managers' answer: writing it on **your own** request is `403`. A manager's decision notifies the requester. |

### Suggestions

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/suggestions?status=` | `view:suggestions` | `{ items: [{ …suggestion, votes, votedByMe }] }` |
| POST | `/suggestions` | `create:suggestions` | `{ title, body? }` |
| PATCH | `/suggestions` | `manage:suggestions` | `{ id, status?: "open"|"planned"|"implemented"|"declined", statusNote? }` |
| POST | `/suggestions/[id]/vote` | `vote:suggestions` | → `201 { ok, votes }`; `409` if already voted |
| DELETE | `/suggestions/[id]/vote` | `vote:suggestions` | retract → `{ ok, votes }` |

### Calendar / notifications / changelog

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/calendar-events?from&to` | `view:calendar` | ISO date filters |
| POST | `/calendar-events` | `create:calendar` | `{ title, description?, kind?, startsAt!, endsAt?, allDay?, location?, teamId? }` |
| PATCH | `/calendar-events` | author or `manage:calendar` | `{ id, … }` |
| DELETE | `/calendar-events?id=` | `delete:calendar` | |
| GET | `/notifications?unreadOnly&limit&cursor` | `view:notifications` | `{ items: [{ id, kind, title, body, href: null, readAt, createdAt }], unreadCount, nextCursor }` (own only) |
| PATCH | `/notifications` | `manage:notifications` | `{ all?: true, ids?: [], read?: true }` — only the caller's own rows are ever touched |

Notifications are created by the backend (never by clients), always for the
person concerned and never about their own action: `request_updated` (a manager
decided/answered your request), `commendation`, `warning`, `evaluation`
(completed only), `training_assigned`, `rank_change`, `standing_change`.
`href` is currently always `null` (the backend does not know frontend routes).
| GET | `/changelogs` | `view:changelog` | newest-first; entries grouped per row |
| POST | `/changelogs` | `create:changelog` | `{ version, title, body?, entries?: [{type?, text}], releasedAt? }` |
| PATCH | `/changelogs` | `manage:changelog` | `{ id, version?, title?, body?, entries? }` |
| DELETE | `/changelogs?id=` | `delete:changelog` | |

### Applications (staff) & public forms

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/applications` | `view:applications` | all forms (any status) |
| POST | `/applications` | `manage:applications` | `{ slug, title, description?, status?: "open"|"closed", form: [{key, label, type?, required?}] }` |
| PATCH | `/applications` | `manage:applications` | `{ id, title?, description?, status?, form? }` (form edits affect future submissions only) |
| GET | `/applications/submissions?applicationId&status&limit&cursor` | `view:application_submissions` | `ip` nulled without `view:ip_details` |
| PATCH | `/applications/submissions` | `manage:application_submissions` | `{ id, status?: "submitted"|"reviewing"|"accepted"|"denied", reviewNote? }` (stamps reviewer) |
| GET | `/applications/privacy?applicationId=` | `view:applications` | `{ applicationId, privacy }` |
| PUT | `/applications/privacy` | `manage:application_privacy` | `{ applicationId, privacy: {} }` — an opaque object the frontend owns, stored as-is; bounded (≤ 10 KB, ≤ 4 levels, ≤ 100 keys) with no `$`-prefixed or dotted keys, else `400`. |
| GET | `/public/applications?slug=` | **none** | open forms only: `{ items: [{ id, slug, title, description, form }] }` or single |
| POST | `/public/applications` | **none** (rate-limited) | `{ slug, applicantName, applicantContact?, answers: {key: string} }` → `201 { ok, id }`. Required answers enforced; each ≤5000 chars. |

### Dashboard / search / analytics

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/dashboard/summary` | `view:dashboard` | `{ generatedAt, panels: { staff, evaluations, training, calendar, announcements, activity } }`; each panel `{ name, ok, data }` — render `ok:false` panels as empty states. |
| GET | `/search?q&types=` | `view:search` (+ per-type perms) | `q` 2–120 chars (rate-limited 60/min). `types` ⊆ `documents,staff,changelog,calendar`. → `{ query, items: [{ type, id, title, snippet, href }] }` |
| GET | `/analytics` | `view:analytics` (`view:analytics_sensitive` adds `sensitive`) | `{ generatedAt, staff, documents, training, evaluations, applications, suggestions, sensitive|null }` |

### Settings / profile links / media

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/settings` | `view:settings` | `{ profile: {…}, appearance: { theme, accent, backgroundId }, language, notifications: {} }` |
| PUT | `/settings` | `manage:own_profile` | `{ profile?: { displayName?, pronouns?, bio?, timezone?, avatarUrl?(Cloudinary), bannerUrl?(Cloudinary) }, appearance?, language?, notifications? }` (unknown keys normalized away) |
| GET | `/profile-links?staffId=` | `view:profile_links` | own links by default |
| POST | `/profile-links` | `manage:profile_links` | `{ label, url, orderIndex? }` — URL host must be allow-listed (discord/github/twitch/…); `400` otherwise |
| PATCH | `/profile-links` | `manage:profile_links` | `{ id, label?, url?, orderIndex? }` (own links only) |
| DELETE | `/profile-links?id=` | `manage:profile_links` | (own links only) |
| GET | `/backgrounds?kind=` | `view:backgrounds` | shared + own. `kind`: `background|avatar|banner|media` |
| POST | `/backgrounds` | `upload:media` (`manage:backgrounds` if `shared:true`) | `{ name, url!(Cloudinary https), publicId?, kind?, shared? }` — persists metadata for an already-uploaded asset. There is no archive/delete endpoint yet (listed under *Not implemented* in `BACKEND_PRODUCTION_READINESS.md`). |
| POST | `/media/sign` | `upload:media` | `{ purpose?: "avatar"|"banner"|"background"|"media" }` → signed direct-upload grant (see §6) |

### Audit & admin

| Method | Path | Auth | Notes |
| ------ | ---- | ---- | ----- |
| GET | `/audit?action&severity&actorId&limit&cursor` | `view:audit` | append-only. `ip` nulled without `view:ip_details`. |
| GET | `/admin/sessions?staffId=` | `view:admin_sessions` | active sessions + public staff (≤200) |
| POST | `/admin/sessions` | `manage:admin_sessions` (+ lower-rank target) | `{ staffId }` → revokes all their sessions + bumps token version |
| GET | `/admin/login-history?staffId&limit&cursor` | `view:login_history` | `{ items: [{ …event, staff|null }], nextCursor }` |

---

## 6. Media upload flow (Cloudinary)

The backend never receives file bytes. Flow per upload:

```
1. POST /api/media/sign  { "purpose": "avatar" }   (auth + upload:media)
   → { cloudName, apiKey, timestamp, folder, signature, uploadUrl,
       fields: { api_key, timestamp, folder, signature } }

2. POST multipart/form-data to uploadUrl (https://api.cloudinary.com/…)
   fields: file=<bytes>, api_key, timestamp, folder, signature
   → Cloudinary returns { secure_url, public_id, … }

3. POST /api/backgrounds  { "name": "…", "url": secure_url,
       "publicId": public_id, "kind": "avatar" }   (auth + upload:media)
   → 201 persisted metadata
   — or PATCH /api/staff/[id] { "avatarUrl": secure_url }
   — or PUT /api/settings { "profile": { "avatarUrl": secure_url } }
```

Notes:

- Grants are single-purpose: the signature binds `folder` + `timestamp`;
  uploads outside `pridehaven/<purpose>` fail at Cloudinary.
- Stored URLs **must** be `https://res.cloudinary.com/<your-cloud>/…` —
  anything else is rejected with `400`. Never accept pasted URLs from other
  hosts for avatar/banner/background fields.
- `503 service_unavailable` from `/media/sign` means Cloudinary is not
  configured on the backend; surface a friendly "uploads unavailable" state.

---

## 7. Rate limits (429 shape)

```json
{ "error": "Too many requests. Please slow down.",
  "code": "rate_limited",
  "details": { "retryAfterSeconds": 600 } }
```

Honor `Retry-After` / `details.retryAfterSeconds`. Tightest buckets: login
(20/10min per IP, 8/10min per username), public submissions (5/hour per IP),
password changes (5/15min), search (60/min), upload grants (30/min).

---

## 8. Frontend environment

| Variable | Required | Notes |
| -------- | -------- | ----- |
| `NEXT_PUBLIC_API_URL` | **yes** | Backend origin, e.g. `https://pride-portal-backend-v1-eta.vercel.app` (**no trailing slash**). |
| `NEXT_PUBLIC_APP_ENV` | optional | Frontend-only flag; the backend never reads it. |

Nothing else. No database or Cloudinary secrets on the frontend — ever.

---

## 9. Behaviors the frontend must implement

1. **Boot:** `GET /api/auth/session` → gate routes on `authenticated`,
   `mustChangePassword`, and `permissions`.
2. **401 anywhere** → clear local auth state → login screen (session may have
   expired or been revoked). **`403 password_change_required`** → change-password
   screen (the backend enforces it; the UI only reacts).
3. **403 on a mutation** → show the `error` message (permission / CSRF /
   impersonation-block). If it happens right after login, re-fetch session
   (permissions may have changed).
4. **Renew proactively** using `session.idleExpiresAt - warningMs`.
5. **CSRF:** attach `X-CSRF-Token` to every `POST/PATCH/PUT/DELETE`. Take the
   token from the login/renew/**session** response (never from `document.cookie`
   — it is not readable cross-site). After a reload, `GET /api/auth/session`
   gives it back.
6. **Impersonation banner:** when `impersonating`, show "Viewing as X" with an
   exit button (`DELETE /api/auth/impersonation`); expect mutations to `403`
   in read-only mode.
7. **Dates:** parse ISO strings; send ISO strings (or anything `new Date()`
   accepts) for date fields.
8. **Lists:** follow `nextCursor`; don't assume offsets.
9. **Uploads:** implement the 3-step §6 flow; never POST files to the backend.
10. **Public forms:** usable logged-out; handle `429` and per-field `400`s.
