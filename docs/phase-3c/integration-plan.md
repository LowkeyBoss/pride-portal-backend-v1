# Phase 3C proposal: one verified development portal

**Status: plan only; implementation requires approval.** The proposed first milestone is a reproducible frontend → HTTP API → disposable MongoDB connection, tested through an ordinary browser. It is not a deployment, a connection to a shared database, or permission to provision real people. Phase 3B already exercised that path in a temporary browser harness. The work here is to make it repeatable for developers outside the harness, document supported workflows and expose failures honestly.

## Starting point and environment boundaries

Use the [Phase 3B handoff](../../handoff/phase-3b/final-review.md), backend implementation `eea2243a5b4d96f08b17aaf3f07730cfe97cacef`, handoff `146dbdc3846375bb3b513ab6ebf2265b29b07e0a`, and the pinned frontend with all five patches. Do not silently substitute either repository's latest branch. First produce a baseline manifest and verify patch hashes and a clean replay. Keep Phase 3C changes separate from the accepted artifacts.

| Environment | Intended topology | Boundary |
|---|---|---|
| Development (proposed first milestone) | Two local processes, two trusted HTTPS `.test` origins resolving to loopback, private single-node Mongo replica set, generated development-only configuration. Browser talks to the frontend and the actual API, not a mock. | Disposable synthetic records only. No production credentials, shared cloud URI, inherited `.env.local`, OAuth, or media integration. No public dev database port. |
| Preview (design only) | Separate frontend/API origin pair with a dedicated non-production database, secrets and allowlist. If the browser runs outside the workspace, use a browser-reachable HTTPS gateway routing `/api/*` to the backend, not the browser's `localhost`. | Separate approval before any hosted environment, configuration or deployment. No wildcard preview origins, shared preview cookies, or preview access to production data. Build with the exact approved public API URL. |
| Production | Outside Phase 3C development acceptance. | No reads, credentials, configuration changes, migrations, deployments or staff provisioning. A production-mode **build** in local tests is not a production environment. |

## Proposed work and pass gates

### 1. Configuration and connectivity

Create a local-only runbook and preflight that prints non-secret origin, database **alias**, adapter mode and revision. Abort if an origin is not an approved dev origin, an external Mongo URI is supplied in disposable mode, the DB name is absent/ambiguous, or the two origins resolve outside the intended local environment. Use a fresh secret directory excluded from version control. Never print full URIs, tokens, cookies, hashes or passwords. Keep frontend and backend processes and logs distinct.

| Setting | Proposed development treatment |
|---|---|
| Frontend `NEXT_PUBLIC_API_URL` | Explicit HTTPS origin of the local API, e.g. `https://api.pride-backend.test` with the actual listening port if nonstandard. The client normalizes the `/api` suffix. Verify the resolved path has exactly one `/api`. This is public build-time config; restart/rebuild after changes. |
| Frontend `NEXT_PUBLIC_APP_ENV`, `NODE_ENV` | Select the existing external-service mode (`production` in the frontend config) **with dev endpoints only**. A plain development launch can select demo; a production build rejects an empty or relative API base. For a future same-origin gateway use an explicit absolute HTTPS origin and route `/api` before the frontend's legacy handlers. Verify requests really reach Mongo-backed routes. |
| Frontend optional settings | Use a bounded `NEXT_PUBLIC_API_TIMEOUT_MS`; leave Discord OAuth and optional media integrations disabled/unconfigured. Never put `AUTH_SECRET`, DB credentials or private media keys in `NEXT_PUBLIC_*`. |
| Backend `MONGODB_URI`, `MONGODB_DB` | Explicit private replica-set URI and reserved disposable DB name. No default DB if the name guard fails. `TEST_MONGODB_URI` is not a substitute for runtime configuration. Never run destructive suites against a persistent dev DB. |
| Backend `AUTH_SECRET` | Random development-only secret shared only among this backend's instances. Retain across an intentional restart test, not across environments. No reuse of production or preview secrets. |
| Backend `CORS_ORIGINS`, `COOKIE_SAMESITE`, `COOKIE_DOMAIN` | Exact frontend scheme, hostname and port. For the existing cross-site TLS test topology use `none` with Secure cookies; leave domain unset (host-only). For a same-site gateway evaluate `lax` under the actual origin topology. Never broaden cookie domains to fix a failed test. |

**Pass:** local frontend resolves its API, a browser request reaches the backend with a request ID, and backend shutdown produces an unavailable/error state rather than mock success or a loop into the frontend's own routes. No hosted service is required.

### 2. Prove database readiness independently of login

Start the private replica set first. Verify that a primary is elected and the configured DB name matches the guard. Using the application identity, separately verify connection, index initialization and a small transactional write/read/rollback in disposable fixtures. The existing access layer creates indexes, including uniqueness and TTL indexes; a successful `ping` does not prove it has the required privileges. Check the unique non-archived Owner constraint and expected session expiry indexes. Capture names/results, not records or credentials.

For a **later, controlled non-production MongoDB** connection, request separate approval for the named database, network boundary, credential owner, allowed runtime operations, index strategy and retention policy. Use TLS, restricted network access and a principal scoped to that database (collection reads/writes, transactions and necessary index operations); no cluster-admin or cross-environment privileges. If indexes are to be managed separately, verify the current startup behavior before reducing privileges; do not bypass index failures. Stage a connection/readiness check before authorizing writes. Start empty or with approved synthetic data; do not import staff or migrate held records. Legacy PostgreSQL remains a separate regression-test dependency, not a portal data fallback.

**Pass:** healthy primary, correct isolated DB, index creation and transactions verified; wrong DB/credentials, unavailable primary or insufficient index permissions produce a controlled failure. Teardown only the named fixture resources.

### 3. Prove CORS, secure cookies and real sessions

Test credentialed preflight, actual GET and mutation from the allowed origin. Check exact `Access-Control-Allow-Origin`, credentials support, `Vary: Origin`, request headers (`Content-Type`, `X-Requested-With`, `X-CSRF-Token`, `If-Match` as appropriate), and readable request IDs. An unauthorized origin must not obtain a credentialed response or perform a sensitive mutation. Public, credential-less endpoints have a different policy. Do not treat a successful command-line request as browser proof.

Drive anonymous → login → mandatory password replacement → refreshed session → effective permissions → protected page → logout. Verify `credentials: include`, host-only Secure/HttpOnly session cookie, appropriate SameSite, and no browser token storage. The CSRF cookie is distinct from the HttpOnly session cookie. Verify matching double-submit tokens; a supplied mismatched header must fail. Where the frontend cannot read a host-only API CSRF cookie, test the existing fallback requiring both the exact allowed Origin and preflighted `X-Requested-With: XMLHttpRequest`. Do not disable CSRF or relax CORS. Test refresh, expiry, stale credentials after rotation and revocation while signed in. Include a browser with third-party cookies blocked; if the split-origin topology fails, document it and use the same-origin gateway rather than weakening protections.

### 4. Verify API contracts and failure behavior

Build a route matrix from actual UI network calls: method/path, caller, required permission, request and response shape, success/denial status, empty state and adapter. Start with health, session, effective permissions and directory; then profile/settings, permission writes and revisions, applications/consent, changelog, calendar and audit. For each supported workflow, pair a direct HTTP assertion with a browser assertion. Check filtering **before serialization**, civil dates vs immutable UTC instants, cursor/revision handling, and audit attribution. For every other visible feature record **connected**, **explicitly unavailable**, or **blocked by a documented contract gap**—never count a placeholder or mock response as integrated.

Probe `/api/health` and the origin diagnostic locally. Expect 200 for reachable Mongo and 503 for unavailable Mongo; report optional media separately. Test the actual protected read/write in addition to health. Exercise 401 expiry, 403 denied/first-login, invalid input, stale `If-Match`, rate limiting, timeout, malformed response and backend outage. Preserve safe error codes, retry guidance and request IDs; no raw DB errors or sensitive response bodies in evidence. Never automatically replay a non-idempotent write on timeout.

**Dashboard exclusion:** keep the summary unavailable and verify that the stats cards—including the hard-coded “+2 today”—are not displayed as real values. A heading or health 200 is not proof of a working summary. See the [field-by-field contract decision](../phase-3b/dashboard-summary-contract.md). Changing the metric definitions or the UI to support partial panels is a separate decision.

### 5. Five-rank acceptance in a disposable environment

Use synthetic identities only. Verify the setup starts with exactly one fixture Owner and no real people. Sign in independently as each rank; do not use impersonation as a replacement for login. Compare visible controls **and direct API decisions**:

| Rank | Critical assertions |
|---|---|
| Owner | Manage assignments, preserve Owner protection, archive/delete changelog, audit a grant/revoke and remove an individual decision back to inheritance. |
| Admin | Baseline application review; no self-elevation, permission administration or implicit consent bypass. Lower-rank termination only after an explicit Owner grant; peer Admin and Owner remain forbidden even then. |
| Senior Moderator | No baseline identifiable review. Owner individual exception works on an existing session; review does not grant history/bypass; revoke on the same session and verify the next protected read is denied. |
| Moderator | Working roster permitted; no identifiable review, privacy bypass or governance escalation. Test ordinary user grant vs rank denial, user revoke, and return to inheritance on a permitted ordinary capability. |
| Junior Moderator | Minimal roster and own profile; direct reads, lists, search, notifications and audit must not expose other members' private data or application answers. Forbidden rank/individual grants stay forbidden. |

Across all five: test first-login replacement, login/logout, profile edits, preference persistence, leap-day display in all three approved formats, calendar date-only storage and UTC audit times. Use a real synthetic application with both authorized content and a diagnostic sentinel; verify what is present as well as what is absent. Run a restart and repeat the protected read against the same disposable DB; verify revoked access does not return. End with zero active test sessions and no uncaught page errors.

## Deliverables, rollback and approval boundary

Deliver a developer runbook, two non-secret environment templates, pinned revision/patch manifest, service/route matrix, readiness results, five-rank browser/direct API evidence, and teardown/recovery instructions. Acceptance requires both full suites (Mongo and PostgreSQL included, skips counted separately), both lint/type/build gates, verified permissions/PII boundaries, no accidental external traffic and an explicit limitation list. Stop on any production hostname, cross-environment credential, inconsistent effective permission, unexpected disclosure, missing index, or misleading metric.

If a gate fails: stop the local processes, retain sanitized evidence, return the **code** to the Phase 3B review baseline in a clean disposable copy, and recreate only the fixture DB. Revoke temporary dev credentials if issued; do not run an inverse migration or delete a shared database. A rollback must not undo the preserved Phase 3B handoff.

**Decision requested:** approve only the local disposable integration work in steps 1–5. Connecting a persistent non-production MongoDB, enabling a hosted preview, creating initial real staff accounts, pushing, merging and deploying are separate gates. The milestone ends **ready for** controlled MongoDB connection and provisioning, not with either action already performed.
