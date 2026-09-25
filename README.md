# Pride Haven Staff Portal — Backend

Standalone API backend for the Pride Haven Staff Portal. Deployed as its own
Vercel project, independent of the frontend. Owns authentication,
authorization, all business rules, and all persistence.

- **Runtime:** Next.js App Router API routes (Node.js runtime) on Vercel
- **Database:** MongoDB (Atlas recommended), serverless-safe pooled client
- **Media:** Cloudinary (signed direct-upload grants; secrets stay server-side)
- **Auth:** HttpOnly cookie sessions (+ `Authorization: Bearer` for non-browser clients)

Frontend developers: start with
[`FRONTEND_BACKEND_INTEGRATION.md`](./FRONTEND_BACKEND_INTEGRATION.md).

---

## 1. Local development

**Prerequisites:** Node.js ≥ 20, a MongoDB database (Atlas free tier works;
for local-only dev any reachable MongoDB, replica set recommended for
transactions).

```bash
npm install
cp .env.example .env
# edit .env: at minimum MONGODB_URI, AUTH_SECRET, CORS_ORIGINS
npm run dev
```

The API listens on `http://localhost:3000/api/*` by default.

### Create the first owner account

```bash
SEED_OWNER_USERNAME=owner \
SEED_OWNER_PASSWORD=a-very-long-initial-password \
npm run seed
```

(`npm run seed` also reads `.env` via `--env-file`.) The owner must change
their password on first login. The script is idempotent — it exits quietly if
an owner already exists.

### Useful commands

| Command           | Purpose                                              |
| ----------------- | ---------------------------------------------------- |
| `npm run dev`     | Start the dev server                                 |
| `npm run build`   | Production build (needs **no** env vars to compile)  |
| `npm run start`   | Serve the production build                           |
| `npm run lint`    | ESLint                                               |
| `npm run typecheck` | `tsc --noEmit`                                     |
| `npm test`        | Vitest: unit tests + MongoDB integration tests       |
| `npm run seed`    | Create the initial owner account                     |
| `npm run seed:test` | TEST-ONLY: seed fictional fixtures into `pridehaven_test` |
| `npm run inspect:test` | TEST-ONLY: print collection counts + indexes for a test DB |

Integration tests need a MongoDB. By default they use `mongodb-memory-server`
(downloads a `mongod` binary on first run); if the download is blocked they
skip with a warning and the unit tests still run. To run them against any
reachable MongoDB instead — e.g. a CI service container or local docker:

```bash
docker run --rm -d -p 27017:27017 mongo:7
TEST_MONGODB_URI=mongodb://localhost:27017 npm test
```

The suite uses its own database (`TEST_MONGODB_DB`, default
`pridehaven-integration-test`) and **drops it on completion** — only ever
point `TEST_MONGODB_URI` at a disposable instance.

---

## 2. Deploying to Vercel

1. Push this repository to GitHub and **Import Project** in Vercel
   (Framework Preset: Next.js — auto-detected; no build settings to change).
2. Add the environment variables below (Project Settings → Environment
   Variables). Set them for **Production**; add **Preview** values if you
   want preview deployments to hit a staging database.
3. Deploy. Verify `GET https://<backend-domain>/api/health` returns
   `{ "ok": true, "database": "connected", ... }`.
4. Seed the owner account once (from your machine, pointed at the production
   database):
   ```bash
   MONGODB_URI="<production-uri>" SEED_OWNER_USERNAME=owner \
     SEED_OWNER_PASSWORD="<long-random-password>" npm run seed
   ```

### Required production variables

| Variable      | Example / notes                                              |
| ------------- | ------------------------------------------------------------ |
| `MONGODB_URI` | Atlas connection string **including the database name**, e.g. `mongodb+srv://user:pass@cluster0.xxx.mongodb.net/pridehaven?retryWrites=true&w=majority` |
| `AUTH_SECRET` | Long random string (≥ 16 chars). All sessions invalidate if changed. |
| `CORS_ORIGINS` | Comma-separated frontend origin(s), e.g. `https://www.pridehaven.xyz,https://pridehaven.xyz` |

### Required when frontend ≠ backend site (the normal setup)

| Variable          | Value  |
| ----------------- | ------ |
| `COOKIE_SAMESITE` | `none` |

Cross-site cookies require `SameSite=None; Secure`. Without this, browsers
will not send the session cookie from the frontend origin to the backend
origin and logins will appear to "not stick".

### Optional variables

| Variable                 | Purpose |
| ------------------------ | ------- |
| `MONGODB_DB`             | Override DB name if it cannot be derived from the URI. |
| `COOKIE_DOMAIN`          | Rarely needed. Only if frontend+backend share a parent domain. |
| `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` | Enable `POST /api/media/sign` direct-upload grants. All three required together. |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` / `DISCORD_REDIRECT_URI` | Enable “Sign in with Discord”. Redirect URI must be `https://<backend-domain>/api/auth/discord/callback`. |
| `CORS_PUBLIC_OPEN`       | `true` to let **public, unauthenticated** endpoints serve any browser origin (no credentials). Authenticated endpoints are unaffected. |

There are no `NEXT_PUBLIC_*` variables — the backend exposes no secrets to
browsers by design.

### Environment separation (Production / Preview / Development)

- **Production:** real Atlas database, real `AUTH_SECRET`, production frontend
  origin(s) in `CORS_ORIGINS`, `COOKIE_SAMESITE=none`.
- **Preview:** point at a staging database (separate `MONGODB_URI`) and add the
  Vercel preview frontend origin to `CORS_ORIGINS`, or omit it to keep previews
  API-isolated.
- **Development:** local `.env`; `http://localhost:3000` is allowed automatically
  outside production.

### Post-deploy checklist

- [ ] `GET /api/health` → `200 { ok: true, database: "connected" }`
- [ ] Owner account seeded; first login forces a password change
- [ ] Frontend origin in `CORS_ORIGINS` (exact scheme + host, no trailing slash)
- [ ] `COOKIE_SAMESITE=none` when frontend/backend are on different sites
- [ ] Cloudinary vars set (if uploads are used) — `/api/health` reports `media`
- [ ] Discord vars + redirect URI match (if Discord login is used)

---

## 3. Architecture overview

```
Browser / app  ──HTTPS+cookies/Bearer──▶  Vercel (Next.js API routes)
                                                │  pooled, cached client
                                                ▼
                                            MongoDB Atlas
                                                
Media:  client ──signed grant──▶ backend ──direct upload──▶ Cloudinary
        client ──asset URL+publicId──▶ backend ──validate+store──▶ MongoDB
```

- **One source of truth:** sessions, ranks, permissions, and every business
  rule are enforced server-side on every request. The frontend renders UI
  only; it never decides access.
- **No build-time services:** `next build` compiles with zero env vars. Every
  runtime dependency fails at request time with a safe JSON error
  (`{ error, code }`, `503` for missing configuration) — never a stack trace
  or secret.
- **Serverless-safe:** the MongoDB client is cached across warm invocations;
  rate limiting, sessions, and audit are all persisted in MongoDB (no
  in-memory state, no filesystem writes, no background workers).
- **Multi-document safety:** related writes (staff administration, warning
  pairs, document+revision, session revocation) run in MongoDB transactions
  when the deployment supports them (Atlas always does), with a safe fallback
  for standalone servers. Document version guards are enforced atomically in
  the update filter itself, so optimistic concurrency holds even without
  transactions.

### Repository layout

```
src/
  app/api/            62 route handlers (see FRONTEND_BACKEND_INTEGRATION.md)
  app/page.tsx        Static landing page (no DB access, ever)
  db/
    mongo.ts          Pooled client, CRUD helpers, transactions, indexes
    collections.ts    Collection typings + API shapes
  lib/
    auth.ts           Passwords, sessions, cookies/Bearer, CSRF, publicStaff
    permissions.ts    Rank hierarchy + 107-key permission catalog (pure logic)
    services.ts       Audit log, activity feed, Mongo rate limiter
    documents.ts      Document visibility/edit rules
    media.ts          Cloudinary grants + URL validation (server-side only)
    cors.ts           Central CORS policy (edge-safe)
    env.ts            Central env config (lazy, build-safe)
    errors.ts         ApiError + stable error codes
    http.ts           Response helpers, validation, pagination, body limits
    route.ts          Handler wrapper: errors, request IDs, access logs
                    (+ centralized OPTIONS preflight, re-exported by every route)
scripts/seed.mjs          Idempotent owner-account seeding (reads MONGODB_URI)
scripts/seed-test-data.mjs  TEST-ONLY fictional fixture seeder (TEST_MONGODB_URI)
scripts/inspect-test-db.mjs TEST-ONLY collection/index inspector (TEST_MONGODB_URI)
```

### Collections (34)

`staffAccounts staffSessions loginEvents rateLimitHits permissionOverrides
auditLogs staffActivity staffRecords staffHistory evaluationTemplates
evaluations evaluationSchedules trainingModules trainingAssignments documents
documentRevisions documentCollaborators documentBookmarks teams teamMembers
teamBulletins commendations announcements announcementReads requests
suggestions suggestionVotes calendarEvents notifications changelogs
applications applicationSubmissions profileLinks backgrounds`

Indexes are created automatically (idempotently, once per warm instance) —
no migration step. TTL indexes expire rate-limit hits and dead sessions.

### Test-only data tooling (`pridehaven_test`)

`scripts/seed-test-data.mjs` populates a **test** database with fictional,
obviously fake fixtures so the frontend has realistic data to render: 10 staff
accounts covering every rank and status (owner → junior mod, plus disabled,
suspended, terminated and archived), sessions, login events, permission
overrides, audit/activity/records/history, evaluations + schedules, training
modules + assignments, documents + revisions + collaborators + bookmarks,
teams + members + bulletins + commendations, announcements + reads, requests,
suggestions + votes, calendar events, notifications, changelogs, application
forms + submissions, profile links, and background/media metadata — plus the
same indexes the app creates at runtime. It is idempotent (deterministic ids,
upserts) and never prints secrets.

All fixture accounts share one fictional password, printed by the script
(`TestPride!Portal-2026` at the time of writing) — it is test data, not a
secret. Usernames look like `test.owner`, `test.admin`, `test.senior`,
`test.mod`, `test.junior`, `test.member`, `test.disabled`, `test.suspended`,
`test.terminated`, `test.archived`.

```bash
# Seed the test database (requires an explicit TEST_MONGODB_URI):
TEST_MONGODB_URI="mongodb+srv://USER:PASS@cluster.../pridehaven_test?..." \
  npm run seed:test

# Preview without connecting: SEED_DRY_RUN=1 npm run seed:test
# Start from scratch:      SEED_RESET=1 npm run seed:test   (drops ONLY the test DB)

# Inspect what exists (counts + indexes only, never document contents):
TEST_MONGODB_URI="..." npm run inspect:test
```

Both scripts refuse to run unless **all** of the following hold — verified by
`src/test-data-script-guards.test.ts`:

- `TEST_MONGODB_URI` is set (they **never** read `MONGODB_URI`, and say so if
  that is the only variable present)
- the target database name contains `test` (checked before connecting *and*
  again on the connected database)
- `NODE_ENV` is not `production`
- the connection string is a well-formed `mongodb://` / `mongodb+srv://` URI


---

## 4. Security model (summary)

- scrypt password hashing; HMAC-signed opaque session tokens; absolute (12h)
  + idle (45m) expiry; token-version revocation on password/status change.
  Login burns equal hash work for unknown usernames, so response timing does
  not reveal which accounts exist.
- Double-submit CSRF (`ph_csrf` cookie + `X-CSRF-Token` header) for all
  cookie-authenticated mutations; strict origin checking (the `null` origin
  is never trusted or reflected), with origin-only checks where a stale CSRF
  cookie must not matter (login, logout).
- Rate limiting is persisted in MongoDB and burst-safe: concurrent serverless
  invocations racing the same bucket can never collectively exceed the limit.
- Rank hierarchy + deny-wins permission overrides; owner-only permissions can
  never be delegated; read-only impersonation blocks all mutations and strips
  sensitive permissions; audit always records the **real** actor.
- All request input validated (shape, enums, lengths, dates); user input is
  never spread into Mongo operators; regexes are escaped; JSON body limits
  enforced (16 KB default, 256 KB for document-scale endpoints).
- Stored media URLs must be genuine `https://res.cloudinary.com/…` URLs
  (pinned to your cloud when configured); the server never fetches
  user-supplied URLs. Profile links are host-allow-listed.
- Authenticated responses are `Cache-Control: private, no-store`; error
  responses never include secrets, URIs, or stack traces; logs carry request
  IDs without credentials.

See `FRONTEND_BACKEND_INTEGRATION.md` for the complete API contract.
