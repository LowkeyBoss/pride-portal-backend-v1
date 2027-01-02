# Private database initialization and Owner bootstrap

## Status and scope

This is an implementation and review package for a **disabled-by-default**, private browser workflow. It is not a Production approval, deployment, live database inventory, or claim of Production readiness.

No Production MongoDB was accessed or changed while preparing this revision, no Production secret was retrieved, and no Vercel configuration was changed or deployed. `scripts/seed.mjs` and its explicit-target and hosted-environment safeguards are unchanged. All verification uses disposable databases and synthetic identities.

The four API routes return the normal `404` when their feature gates are not explicitly configured. The `/bootstrap` page remains available as a disabled-status page and does not contact MongoDB in that state. Schema initialization and Owner creation are separate operations; neither is authorized by this implementation package.

## What the two reported login attempts can and cannot explain

This is a **code-derived explanation, not a verified live finding**:

- `POST /api/auth/login` calls the MongoDB-backed rate limiter and account lookup. The ordinary DAL's `getDb()` calls `ensureIndexes()` once per warm server instance; collection access can therefore initialize the application catalog and indexes.
- The login route calls `logAttempt()` for unknown accounts, bad passwords, inactive accounts, and successful logins. Each ordinary attempt can insert one `loginEvents` document. Two attempts can therefore produce two events.
- `/api/health` only obtains the client and pings MongoDB; it does not initialize application indexes.
- Index creation is cached per warm instance, so two attempts can initialize schema on different instances or race on the same catalog. Exact existing indexes are idempotent; this code does not drop or recreate them.

Only a separately authorized, read-only Atlas inventory can establish the actual collection/index before-and-after state and the two events' identifiers, reasons, and timestamps. That inventory was not available in this revision's sandbox. Do not treat the hypothesis above as proof about Production.

## Components

| Area | Implementation |
| --- | --- |
| Application catalog | `src/db/collections.ts` exports the runtime collection catalog shared by the typed DAL and planner. |
| Index catalog | `src/db/mongo.ts` exports the expected index definitions and transaction-support inspection. Runtime index creation remains cached; planning does not call it. |
| Read-only planner | `src/db/initialization.ts` lists collections/indexes, counts documents, reads projected Owner metadata, and reports transaction capability and a canonical plan digest without schema writes. |
| Reconciliation | The planner reports exact/missing/conflicting/unexpected indexes, missing collections, unexpected collections/data, Owner states, and proposed missing-only actions. |
| MFA | `src/lib/bootstrap-mfa.ts` implements RFC 6238 TOTP verification and target-bound, expiring HMAC access tokens. There is deliberately no secret-returning enrollment endpoint. |
| Private browser access | `src/lib/bootstrap-target.ts` binds targets and requests, checks origin/non-simple mutation headers, and issues a host-only HttpOnly SameSite=Strict cookie. |
| Durable execution | `src/lib/bootstrap-execution.ts` persists separate initialization and Owner runs, leases, MFA-step replay protection, recovery state, and catalog/plan/schema digests. |
| Database initialization | `POST /api/bootstrap/initialize` creates only missing application collections/indexes, checks the transition and final inventory, and records a verified schema without creating an Owner. |
| Owner creation | `POST /api/bootstrap/execute` requires a completed verified initialization, performs read-only duplicate/Owner prechecks, and inserts one Owner in a mandatory MongoDB transaction. |
| Browser console | `src/app/bootstrap/page.tsx` and `BootstrapConsole.tsx` provide same-origin MFA, detailed plan review, separate initialization/Owner steps, user-supplied credentials, and run recovery. |
| Routes | `POST /api/bootstrap/access`, `GET /api/bootstrap/plan`, `POST /api/bootstrap/initialize`, and `POST /api/bootstrap/execute`. |

## Safety model

### Read-only planning and inventory

`planInitialization()` uses read operations (`hello`, `listCollections`, `listIndexes`, `countDocuments`, and a projected Owner query). It deliberately does **not** use `getDb()`, because the normal DAL calls `ensureIndexes()` as a side effect. A plan request therefore cannot create an application collection or index. Unexpected driver failures are converted to safe errors rather than logged with database values.

The plan contains metadata, not document bodies, connection strings, credentials, password hashes, or MFA secrets. Owner responses contain only ID, username, status, archived state, and `mustChangePassword` (never a password hash). It includes collection/document inventories, internal bootstrap counts, complete index comparisons, Owner states, transaction status, and the current plan digest.

Only the exact collection name **`test`** is preserved and exempted from unexpected-collection evaluation. Its documents and indexes are reported for review but are never reconciled or modified. Every other non-application collection, including one with zero documents, is surfaced as unexpected. Existing `loginEvents` is an expected application collection; its document count is displayed but excluded from the digest because login traffic changes it. Other mutable login/session/rate-limit/audit counts are also excluded from the digest, while collection and index changes still affect it.

The plan digest is canonicalized with sorted object keys and sorted index metadata. It binds execution to the reviewed catalog/state. The schema digest covers collections/indexes without Owner or ordinary document changes. Missing collections and indexes are proposed actions. Conflicting indexes, unexpected collections/indexes, data in unexpected collections, and unavailable/unsupported transactions block schema initialization; any existing Owner additionally blocks a new initialization or Owner run. Document counts for expected collections are reported for operator review; they are not document bodies.

### MFA provisioning and enrollment

- Generate a **unique** base32 secret of 128–512 bits (256 bits recommended) with the approved offline password manager or secret generator. Do not use a command whose output is captured in CI, shell history, logs, chat, or browser storage.
- Enroll that same secret in the operator's authenticator **out of band**. Verify the enrollment privately; never send the secret or a recovery code through the bootstrap API.
- Store the secret only in the approved secret manager and the `BOOTSTRAP_MFA_SECRET` environment setting. Production must never reuse the public RFC test key or any disposable test secret.
- There is intentionally no authenticator-enrollment route and no API response containing the secret. Do not add one that returns or logs it. If enrollment is lost, revoke/rotate the bootstrap secret through the approved operational process before reuse.
- TOTP uses a 30-second step, six digits, and one adjacent step of clock skew. Execution records the accepted step and rejects reuse of that step for an incomplete run.
- A successful MFA check issues a 15-minute, target-bound access token in a host-only, HttpOnly, SameSite=Strict cookie. It is not a portal session and cannot authorize ordinary application APIs.
- Browser mutations require an allowed/same origin and the non-simple `X-Requested-With: XMLHttpRequest` header. Reads require the access cookie; disallowed origins are refused.
- Durable per-IP and global attempt limits supplement the TOTP check. Access throttling and its internal indexes are created only after a read-only transaction-support check; a standalone target is refused before those writes.

### Durable execution, recovery, and Owner invariants

Initialization and Owner creation have separate deterministic run IDs bound to the target fingerprint and catalog digest. Initialization records contain no Owner credential. Owner run records contain a scrypt password hash only while recovery is needed; plaintext passwords are never persisted or logged, and the hash is cleared when the Owner transaction commits. Both kinds of records have a 24-hour TTL and five-minute execution leases.

Each state machine is `prepared -> running -> completed` (or `failed` after a reported attempt failure). Compare-and-set leases prevent concurrent workers. Expired leases can be reclaimed; a valid lease causes a conflict rather than a concurrent write. MFA steps are retained for incomplete-run replay protection. Owner insertion and Owner run completion commit together with snapshot read concern and majority write concern.

Before any internal or application schema write, initialization checks transaction support. It re-reads the plan immediately before collection creation, creates only planned missing collections, re-reads before index creation, creates only missing index definitions, and performs a fresh final inventory. A transition check rejects changes beyond the reviewed missing-only work, including changes to pre-existing documents/indexes and the exact `test` collection. It never drops collections, resets the database, or rebuilds matching indexes. Only after that verification does it mark the initialization completed and store the verified schema/plan digests.

Owner execution never creates application collections or indexes. It requires the completed initialization record, the matching verified schema digest, the deployment catalog digest, and a freshly reviewed current plan digest. The transaction rechecks the initialization binding and every Owner record immediately before insertion.

For an incomplete recovery, the browser sends the stored `originalPlanDigest` and the freshly reviewed current `planDigest`; Owner recovery also sends the verified `schemaDigest` and initialization ID. Initialization recovery uses its own original/current digests. Missing, mismatched, or stale digests are refused. An older incomplete run without a valid stored digest is shown for manual review and cannot be resumed. Completed initialization retries are read-only with respect to application schema; completed Owner retries are idempotent only while the same single active Owner and verification binding still exist. Ambiguous network failures require a plan refresh and review, not a blind retry.

The Owner document follows the existing seed contract: random string ID, allocated `staffCode`, normalized unique username, scrypt hash from `src/lib/password-hasher.js`, `rank: owner`, `status: active`, `mustChangePassword: true`, and `tokenVersion: 1`. No other staff account is created. The existing `active_owner_uq` partial unique index remains a race guard, while the transaction counts every Owner, including archived records. Read-only prechecks refuse an existing Owner or duplicate username before creating a durable run in the ordinary case; transaction checks close the remaining race window. The seed script was not weakened or replaced.

Standalone MongoDB is a hard stop for browser writes and for the access throttling writes described above. The application's non-transactional fallback is intentionally not used. A transactional replica set/Atlas deployment is required for the normal browser workflow.

## Configuration (not applied by this branch)

All values below are placeholders for a separately approved operator process. Do not put real credentials in Git, chat, CI logs, or browser URLs.

### Common settings

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | The explicitly selected MongoDB connection string; never log or publish it. |
| `MONGODB_DB` | Explicit application database name; it must match the URI path when present and must not be `admin`, `local`, or `config`. |
| `AUTH_SECRET` | Existing long random server secret (at least 16 characters) used to sign the bootstrap access token and normal sessions. |
| `BOOTSTRAP_ENABLED=true` | Master switch for private planning/MFA; unset means disabled. |
| `BOOTSTRAP_APPROVAL_REFERENCE` | Non-empty approved change-record reference. This is a procedural gate, not proof of human approval. |
| `BOOTSTRAP_MFA_SECRET` | Unique base32 authenticator secret, 128–512 bits; never a test secret in Production. |
| `BOOTSTRAP_EXECUTION_ENABLED=true` | Separate write switch. Keep unset until MFA, durable execution, and the revised audit are explicitly approved. |

For local disposable use, the target must be loopback and the database name must contain `test` (or `BOOTSTRAP_ALLOW_LOCAL=true` must be deliberately supplied). `BOOTSTRAP_ALLOW_LOCAL` is never a Production setting. The bootstrap integration suites require a loopback disposable target and refuse remote targets before connecting.

CI write attempts are refused outside `NODE_ENV=test`, except for the fixed disposable browser E2E binding: development CI with the exact `pridehaven-bootstrap-browser-test` database and `disposable-ci-browser-test` approval reference, a credential-free loopback URI containing only `directConnection=true`, and the separate execution switch. This is not a general CI bypass. Hosted CI writes and all Production writes remain refused.

### Production additions and hold points

Production additionally requires all of the following, independently verified by the operator:

- `BOOTSTRAP_ALLOW_PRODUCTION=true`.
- `APPROVED_ATLAS_HOST` exactly matching the Atlas hostname (hostname only, not a URI or credential).
- `APPROVED_ATLAS_DATABASE` exactly matching the application database.
- `APPROVED_BACKUP_REFERENCE` identifying an independently verified backup and restore point.
- `CORS_ORIGINS` and `COOKIE_SAMESITE` appropriate for the approved private browser topology; use HTTPS and keep the console same-origin with its API. `COOKIE_DOMAIN` is optional and is not required for the host-only bootstrap access cookie.
- An Atlas replica set (or another explicitly approved transactional MongoDB deployment), and an approved least-privilege database principal.

Do **not** set `BOOTSTRAP_ALLOW_LOCAL`, `SEED_OWNER_PASSWORD`, or any Owner password as a Production bootstrap variable. The browser flow takes the initial Owner credentials directly from the operator; it does not generate or default a password. `SEED_OWNER_*` belongs only to the separately guarded seed procedure.

The target checks bind supplied identifiers; they do not prove ownership or that a backup exists. The operator must verify the Atlas project, cluster, database, backup/restore point, and credential scope independently. If any target is ambiguous, stop. No MongoDB privilege widening, paid infrastructure, Vercel change, deployment, or Production initialization is part of this package.

## Exact browser usage

### Disposable verification

1. Start the backend against a disposable **transactional replica-set** MongoDB with a synthetic database name and test-only bootstrap settings. Do not use a Production URI or a real person's identity.
2. Enroll a test authenticator through the approved local process using a synthetic secret. Open the backend origin's `/bootstrap` page in a browser; do not use Postman or a shell to enter the Owner password.
3. Enter the current six-digit authenticator code and choose **Unlock private console**. The access cookie is HttpOnly and is not readable by JavaScript.
4. Review the read-only plan: all collections and counts, exact `test` preservation, existing `loginEvents`, existing/missing/conflicting/unexpected indexes, Owner states, transaction status, and both current/original digests when a run exists. `GET /api/bootstrap/plan` makes no schema changes.
5. When execution is explicitly enabled, choose **Initialize database** with a **fresh** six-digit code. Review the verified schema result; this step does not request or create Owner credentials.
6. After the fresh plan shows completed initialization, enter a synthetic username, display name, email, a temporary password of at least 24 characters with letters and numbers, its confirmation, and a separate **fresh** six-digit code. Use an approved password manager for the temporary password. Choose **Create Owner**.
7. Confirm the Owner completion message and synthetic `staffCode`. Use the normal login route with that temporary password, then use the normal password-change route/frontend flow to set a new password. The first login must change the temporary password; bootstrap does not create a bootstrap-only login path.
8. Do not create a second Owner. Verify the existing `test` and `loginEvents` fixtures through the approved read-only procedure after both stages.

### Recovery after an interrupted attempt

1. Reload `/bootstrap` and unlock with MFA if the short-lived cookie expired.
2. Refresh the plan and inspect the durable run status, current inventory, original digest, and current digest. Do not start a different Owner identity.
3. Choose **Resume initialization** or **Resume Owner run**, as shown by the plan, and enter a fresh authenticator code. The browser sends the stored original/current digests and, for Owner recovery, the verified schema digest and initialization ID; it does not resend the password. If a digest is missing or stale, refresh/review before retrying.
4. If another worker holds a valid lease, wait for it to expire or for the active attempt to finish. An expired lease may be reclaimed. If a run is completed, verify the existing state through the approved read-only procedure rather than creating another object or Owner.
5. If the result is ambiguous, refresh the plan and review the durable run before any retry. Never blindly submit the same form again.

### Production manual operating procedure (separate authorization required)

1. Obtain explicit authorization for the exact Production target and deployment. Verify the Atlas project/cluster/database in the control plane, the backup and restore point, and the least-privilege principal. Do not widen privileges.
2. With planning enabled only under that authorization, use the private HTTPS console to perform the read-only inventory before any initialization. Record UTC time, exact target identifiers, collection/document counts, Owner states, index comparison, transaction status, catalog digest, and current plan digest in the private change record. Do not record rows, secrets, or credentials.
3. Preserve the exact `test` collection and existing `loginEvents`; review every other unexpected collection and every conflicting/missing index. Do not drop/recreate collections, delete records, reset the database, or unnecessarily recreate indexes. Stop for a separate migration decision if conflicts or unexpected data exist.
4. Confirm transaction support and independently verify the backup/restore point again immediately before writing. Enable `BOOTSTRAP_EXECUTION_ENABLED` only after the separate write approval; keep Production initialization disabled otherwise.
5. Provision a unique Production MFA secret out of band and enroll it privately. Open the private same-origin HTTPS `/bootstrap` page, unlock with MFA, review the fresh plan, and separately authorize and perform **Initialize database**. Do not enter Owner credentials during this stage.
6. Only after the plan shows verified initialization, separately authorize and perform Owner creation. The user must personally enter/confirm the initial Owner identity and password in the private console. Never generate/default an Owner password or use test credentials.
7. After creation, verify exactly one intended active Owner and no duplicate identity. Use the normal login and password-change flow with the temporary password; do not use a bootstrap-only authentication path.
8. For interruption, follow the recovery steps above and re-check the relevant digests and lease state. Disable the execution switch after the separately approved operation. Record the exact SHA, deployment ID if separately authorized, redacted counts, preservation evidence, and unresolved limitations.

## Infrastructure and privacy requirements

- MongoDB must support multi-document transactions for Owner creation. Atlas normally does; a standalone server is a hard stop for this workflow.
- A working backup and restore point must be verified before any Production write. Never drop a database as a rollback strategy.
- The existing database principal must already have only the required read/write/index privileges. If it cannot perform the approved operation, stop and report the blocker; do not widen privileges as a workaround.
- Restrict `/bootstrap` and `/api/bootstrap/*` with the approved private network or edge access layer. MFA is an additional control, not a substitute for making the console private. Keep the console same-origin with its API.
- `bootstrapRuns` temporarily contains a scrypt hash, not plaintext. `bootstrapInitializations` contains only non-credential verification/recovery metadata. Database read access and backups must be protected accordingly; the Owner hash is cleared on completion and both run records expire after 24 hours.
- No paid service or new external infrastructure is required by the code.

## Verification record

The authoritative verification record for this revision is PR #11 CI run `53240306490` for SHA `e2c9069581d400d8570000bdcf05980c68f2bf67`: Vitest `42 passed | 1 skipped` test files and `374 passed | 1 skipped` tests, standalone transaction refusal passed, production build passed, HTTP E2E `88 passed, 0 failed`, general Chrome `34 passed, 0 failed`, and bootstrap Chrome `14 passed, 0 failed`. Local MongoDB-backed verification is unavailable in this sandbox because the memory-server binary download is blocked; CI uses disposable MongoDB 7 replica sets and, separately, a disposable standalone container. The bootstrap browser job covers the separated initialization/Owner flow, stale-digest refusal, and credential clearing. These are disposable verification results, not Production initialization or Owner-creation evidence.

Do not infer Production readiness from CI. Live Atlas inventory, Production MFA enrollment, backup verification, private edge controls, deployment, and explicit rollout approval remain separate hold points.

## Review checklist for the pull request

- [ ] Review the default-deny gates and the four explicitly allowed route exceptions; no other provisioning route is allowed.
- [ ] Review planner read-only behavior, exact `test` preservation, existing `loginEvents`, and conflict/unexpected-data handling.
- [ ] Review transaction preflight before every bootstrap schema write and missing-only reconciliation.
- [ ] Review MFA secret handling, offline enrollment, cookie attributes, origin checks, replay protection, and attempt limits.
- [ ] Review run leases, TTLs, dual-digest recovery, mandatory transactions, and hash clearing.
- [ ] Run the complete suite against disposable replica-set and standalone databases and record the actual result; do not infer it from unit tests or skipped runs.
- [ ] Verify the browser flow in a real browser against disposable data.
- [ ] Confirm no Production credentials, Production data, Vercel changes, or deployment artifacts are included.
- [ ] Obtain explicit Production approval separately; this PR does not grant it.
