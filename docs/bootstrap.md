# Private database initialization and Owner bootstrap

## Status and scope

This is an implementation and review package for a **disabled-by-default**,
private browser workflow. It is not a Production approval, a deployment, or a
claim of Production readiness.

No Production MongoDB was accessed, no Production secret was retrieved, no
Vercel configuration was changed, and nothing was deployed while preparing this
branch. `scripts/seed.mjs` and its hosted-target/credential protections are
unchanged. The workflow was designed for disposable databases and synthetic
identities during verification.

The three API routes are present in the reviewed route inventory but return the
normal `404` when the feature gate is not explicitly configured. The `/bootstrap`
page remains available as a disabled-status page, renders a disabled message,
and does not contact MongoDB in that state.

## Components

| Area | Implementation |
| --- | --- |
| Application catalog | `src/db/collections.ts` exports the runtime collection catalog used by the typed DAL and planner. |
| Index catalog | `src/db/mongo.ts` exports the expected index definitions. Runtime index creation remains cached; planning does not call it. |
| Read-only planner | `src/db/initialization.ts` lists collections/indexes, counts documents, and reads Owner metadata without writes. |
| Reconciliation | The planner reports missing collections/indexes, conflicting definitions, unexpected collections/indexes/data, and existing active or archived Owners. |
| MFA | `src/lib/bootstrap-mfa.ts` implements RFC 6238 TOTP verification and target-bound, expiring HMAC access tokens. |
| Private browser access | `src/lib/bootstrap-target.ts` binds targets and requests, checks origin/non-simple mutation headers, and issues a host-only HttpOnly SameSite=Strict cookie. |
| Durable execution | `src/lib/bootstrap-execution.ts` persists prepared/running/completed/failed runs, leases, MFA step replay protection, and recovery state. |
| Owner creation | `src/lib/bootstrap-execution.ts` creates the catalog/indexes and inserts one Owner in a mandatory MongoDB transaction. |
| Browser console | `src/app/bootstrap/page.tsx` and `BootstrapConsole.tsx` provide same-origin MFA, plan review, password entry, and run recovery. |
| Routes | `POST /api/bootstrap/access`, `GET /api/bootstrap/plan`, and `POST /api/bootstrap/execute`. |

## Safety model

### Read-only planning

`planInitialization()` uses only `listCollections`, `listIndexes`,
`countDocuments`, and a projected Owner query. It deliberately does **not** use
`getDb()`, because the normal DAL calls `ensureIndexes()` as a side effect. A
plan request therefore cannot create a collection or index. Unexpected driver
failures are converted to safe errors rather than logged with database values.

The plan contains metadata, not document bodies, connection strings,
credentials, password hashes, or MFA secrets. Owner responses contain only ID,
username, status, and archived state. The plan digest binds execution to the
reviewed catalog/state; mutable login, session, rate-limit, and audit counts are
excluded from that digest because ordinary traffic can change them.

Missing collections and indexes are proposed actions. Conflicting indexes,
unexpected collections/indexes, data in unexpected collections, and any existing
Owner are blocking conditions. Document counts for expected collections are also
reported for operator review; they are not document bodies. Archived Owners
require review; the browser workflow does not replace, resurrect, or silently
adopt an existing identity.

### MFA and private access

- The server requires a base32 TOTP secret of 128–512 bits. The secret is
  provisioned out of band through the approved operator process; it is never
  placed in `NEXT_PUBLIC_*` variables, URLs, logs, or this document.
- TOTP uses a 30-second step, six digits, and one adjacent step of clock skew.
  Execution records the accepted step and rejects reuse of that step for an
  incomplete run.
- A successful MFA check issues a 15-minute, target-bound access token in a
  host-only, HttpOnly, SameSite=Strict cookie. It is not a portal session and
  cannot authorize ordinary application APIs.
- Browser mutations require an allowed/same origin and the non-simple
  `X-Requested-With: XMLHttpRequest` header. Reads require the access cookie;
  disallowed origins are refused.
- Durable per-IP and global attempt limits supplement the TOTP check. The
  existing proxy/IP trust model remains unchanged.

### Durable execution and Owner invariants

A deterministic run ID is bound to the target fingerprint and catalog digest.
The run record contains a scrypt password hash only while recovery is needed;
plaintext passwords are never persisted or logged. The hash is cleared when the
Owner transaction commits. Run records have a 24-hour TTL, and execution leases
have a five-minute recovery timeout.

The state machine is `prepared -> running -> completed` (or `failed` after a
reported attempt failure). A compare-and-set lease prevents concurrent workers.
Owner insertion and run completion commit together with snapshot read concern
and majority write concern. A standalone MongoDB is refused: the application's
non-transactional fallback is intentionally not used for first-Owner creation.
A lost response can be retried safely; completed retries verify that the same
active Owner still exists.

The Owner document follows the existing seed contract: random string ID,
allocated `staffCode`, normalized unique username, scrypt hash, `rank: owner`,
`status: active`, `mustChangePassword: true`, and `tokenVersion: 1`. The existing
`active_owner_uq` partial unique index remains the final race guard. The seed
script was not weakened or replaced.

## Configuration (not applied by this branch)

All values below are placeholders for a separately approved operator process.
Do not put real credentials in Git, chat, CI logs, or browser URLs.

### Common settings

- `MONGODB_URI`: the explicitly selected MongoDB connection string.
- `MONGODB_DB`: explicit application database name; it must match the URI path
  when a path is present and must not be `admin`, `local`, or `config`.
- `AUTH_SECRET`: an existing long random server secret (at least 16 characters).
- `BOOTSTRAP_ENABLED=true`: master switch; unset means disabled.
- `BOOTSTRAP_APPROVAL_REFERENCE`: a non-empty approved change-record reference.
  This is a procedural gate, not proof that a human approved anything.
- `BOOTSTRAP_MFA_SECRET`: a unique base32 authenticator secret, 128–512 bits.
- `BOOTSTRAP_EXECUTION_ENABLED=true`: a **separate** write switch. It must remain
  unset until MFA and durable execution have been tested and explicitly approved.

For local disposable use, the target must be loopback and the database name must
contain `test` (or `BOOTSTRAP_ALLOW_LOCAL=true` must be deliberately supplied).
The bootstrap integration suites additionally require a loopback replica set and
refuse remote `TEST_MONGODB_URI` targets before connecting. CI write attempts are
refused outside `NODE_ENV=test`, except for the fixed disposable browser E2E
binding: development CI with the exact `pridehaven-bootstrap-browser-test`
database and `disposable-ci-browser-test` approval reference, a credential-free
loopback URI containing only `directConnection=true`, and the separate execution
switch. This is not a general CI bypass. Hosted CI writes and all Production
writes remain refused.

### Production additions

Production additionally requires all of the following, independently verified
by the operator:

- `BOOTSTRAP_ALLOW_PRODUCTION=true`.
- `APPROVED_ATLAS_HOST` exactly matching the Atlas hostname.
- `APPROVED_ATLAS_DATABASE` exactly matching the application database.
- `APPROVED_BACKUP_REFERENCE` identifying an independently verified backup and
  restore point.
- An Atlas replica set (or another explicitly approved transactional MongoDB
  deployment), HTTPS, and the approved least-privilege database principal.

The target checks bind supplied identifiers; they do not prove ownership or that
a backup exists. The operator must verify the Atlas project, cluster, database,
backup/restore point, and credential scope independently. If any target is
ambiguous, stop. No MongoDB privilege widening is part of this workflow.

No Vercel setting is changed by this package. Any future environment change or
deployment requires separate authorization.

## Exact browser usage

### Disposable verification

1. Start the backend against a disposable **replica-set** MongoDB with a
   synthetic database name and the test-only bootstrap settings. Do not use a
   Production URI or a real person's identity.
2. Enroll a test authenticator through the approved local process. Open the
   backend origin's `/bootstrap` page in a browser; do not use Postman or a
   shell to enter the Owner password.
3. Enter the current six-digit authenticator code and choose **Unlock private
   console**. The access cookie is HttpOnly and is not readable by JavaScript.
4. Review the read-only plan: missing items, conflicts, unexpected data, and
   existing Owners. `GET /api/bootstrap/plan` makes no schema changes.
5. When execution is explicitly enabled, enter a synthetic username, display
   name, email, a temporary password of at least 24 characters with letters and
   numbers, its confirmation, and a **fresh** six-digit code. Use an approved
   password manager for the temporary password. Choose **Create Owner**.
6. Confirm the completion message and the synthetic `staffCode`. The first real
   login must change the temporary password. Do not create a second Owner.

### Recovery after an interrupted attempt

1. Reload `/bootstrap` and unlock with MFA if the short-lived cookie expired.
2. Refresh the plan and inspect the durable run status. Do not start a different
   Owner identity.
3. Choose **Resume run** and enter a fresh authenticator code. The browser does
   not need to resend the password; the server uses the protected recovery
   record. If another worker holds a valid lease, wait for it to expire or for
   the active attempt to finish, then refresh and retry.
4. If the run is completed, verify the existing Owner through the approved
   read-only procedure rather than creating another one.

### Production use

Production steps are identical **only after** the independent target/backup
checks, explicit write approval, private HTTPS access control, and a separate
deployment authorization are complete. The console must be served from the
backend's private same-origin HTTPS address. Verify the final active-Owner count
with the approved read-only procedure. This branch does not perform those steps.

## Infrastructure and privacy requirements

- MongoDB must support multi-document transactions for Owner creation. Atlas
  normally does; a standalone server is a hard stop for this workflow.
- A working backup and restore point must be verified before any Production
  write. Never drop a database as a rollback strategy.
- The existing database principal must already have only the required
  read/write/index privileges. If it cannot perform the approved operation,
  stop and report the blocker; do not widen privileges as a workaround.
- Restrict `/bootstrap` and `/api/bootstrap/*` with the approved private
  network or edge access layer. MFA is an additional control, not a substitute
  for making the console private. Keep the console same-origin with its API.
- `bootstrapRuns` temporarily contains a scrypt hash, not plaintext. Database
  read access and backups must be protected accordingly; the hash is cleared on
  completion and the run record expires after 24 hours.
- No paid service or new external infrastructure is required by the code.

## Verification record

Verified in this sandbox on 2026-12-29:

- `npm run typecheck` — passed.
- `npm run lint` — passed.
- Focused Vitest security/catalog/route suites — 30 tests passed across five
  files, including RFC TOTP, target/cookie binding, validation, index
  reconciliation, route inventory, and disabled-route behavior.
- `npm run build` — passed; `/bootstrap` and all three API routes are present.
- Production-mode HTTP smoke checks with no bootstrap configuration — the page
  rendered the disabled message and all three API operations returned `404`.

**CI disposable-database and browser verification passed on 2026-12-29.**
Workflow run `52501461460` at commit `077a8d7` completed successfully with all
four jobs green: lint/typecheck/test/build, HTTP E2E over a production build and
real MongoDB, the existing real-browser E2E job, and the private bootstrap
browser flow job. The bootstrap job used the disposable loopback MongoDB 7
replica set and synthetic MFA/identity values; its complete browser assertion
sequence passed. These are CI results, not a claim about the deployed backend or
Production readiness.

**Local disposable-database verification remains unavailable in this sandbox.**
The sandbox cannot download the `mongodb-memory-server` binary because
`fastdl.mongodb.org` is blocked, so no local MongoDB transaction is claimed.
`src/bootstrap.integration.test.ts` and `src/bootstrap-recovery.integration.test.ts`
use the repository's disposable loopback `TEST_MONGODB_URI` replica-set harness
when available, with synthetic identities only, and fail in CI if that database
cannot be prepared. The CI result above is the evidence for the disposable run;
it is not evidence of Production readiness.

## Review checklist for the pull request

- [ ] Review the default-deny gates and the three explicitly allowed route
  exceptions; no other provisioning route is allowed.
- [ ] Review planner read-only behavior and conflict/unexpected-data handling.
- [ ] Review MFA secret handling, cookie attributes, origin checks, replay
  protection, and attempt limits.
- [ ] Review run leases, TTLs, mandatory transactions, and hash clearing.
- [ ] Run the complete suite against a disposable replica set and record the
  actual result; do not infer it from unit tests or a skipped local run.
- [ ] Verify the browser flow in a real browser against disposable data.
- [ ] Confirm no Production credentials, Production data, Vercel changes, or
  deployment artifacts are included.
- [ ] Obtain explicit Production approval separately; this PR does not grant it.
