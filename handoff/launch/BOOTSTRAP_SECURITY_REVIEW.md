# Bootstrap security review — implementation handoff

Review date: 2026-12-29 (UTC). Scope: feature-branch code only. This is not a
Production security certification or approval.

## Reviewed controls

1. **Default denial:** All four bootstrap API operations return the standard
   404 unless `BOOTSTRAP_ENABLED` and an operator approval reference are set.
   The private page also renders a disabled state. The execution write switch is
   separate and remains unset. CI and standalone-production writes are refused
   except for the fixed, credential-free loopback disposable-browser binding
   documented in `docs/bootstrap.md`; hosted CI writes remain refused.
   `src/routes.test.ts` checks that no other route was added as a bootstrap
   exception.
2. **Read-only planning:** `planInitialization()` does not use `getDb()`, DAL
   initialization, `ensureIndexes()`, `ensureCatalogIndexes()`, inserts,
   updates, deletes, or `createIndex`. It performs a read-only `hello` check,
   lists catalogs/indexes, counts documents, and reads projected Owner metadata
   only. Tests and a code review are required because a disabled route is not
   proof of planner safety.
3. **Reconciliation:** Name-sensitive index comparison identifies exact,
   missing, conflicting, and unexpected indexes; catalog comparison identifies
   unexpected collections. Only the exact `test` collection is preserved and
   exempted; existing `loginEvents` remains an expected application collection.
   Plan data includes document/internal counts, Owner states, transaction
   status, and canonical current/original/schema digests. Schema blockers are
   distinguished from Owner blockers; existing active, inactive, or archived
   Owners block automatic initialization and Owner creation.
4. **MFA:** Secrets are base32-decoded with canonical validation, consumed bits
   are masked, TOTP permits one adjacent 30-second step, and accepted steps are
   bound to runs and cannot be replayed for incomplete attempts. Access tokens
   are HMAC-bound to target fingerprint, expiration, and a random server
   purpose; they do not grant ordinary portal sessions. Secret generation and
   authenticator enrollment are documented as offline operator procedures; no
   route returns or stores a secret in browser storage, URLs, logs, or API
   responses, and Production must use a unique non-test secret.
5. **Browser/API binding:** Bootstrap access requires an allowed or same origin
   and a non-simple custom header on mutations. The access cookie is host-only,
   HttpOnly, Secure in production, and SameSite=Strict. Password entry stays in
   the private same-origin console and is not accepted as a shell/Postman flow.
6. **Credentials:** Password validation requires 24–200 characters including
   letters and numbers; confirmation and normalized unique identity checks are
   enforced. Read-only duplicate/Owner prechecks precede durable run creation;
   scrypt hashing is reused without changing `scripts/seed.mjs`.
7. **Durability/concurrency:** Separate initialization and Owner runs persist
   prepared/running/completed/failed state. Leases use compare-and-set with a
   five-minute recovery window and expiry reclamation. Incomplete recovery
   requires the original run plan digest and a freshly reviewed current plan
   digest; Owner recovery also requires the verified schema binding. Transaction
   support is checked before internal or application schema writes; only missing
   catalog objects are created by initialization and verified by a fresh final
   inventory. Owner creation never creates schema and uses a mandatory
   transaction with snapshot reads and majority writes. Standalone MongoDB and
   non-transactional fallback are refused. The active Owner unique partial
   index and transaction-wide Owner count remain race guards.
8. **Non-disclosure:** Errors do not return stack traces, URIs, credentials,
   TOTP secrets, password hashes, or raw driver messages. Unexpected failures
   log only a fixed category/timestamp record.

## Residual risks / blockers

- PR #11 CI run `53240306490` for SHA `e2c9069581d400d8570000bdcf05980c68f2bf67`
  is the current disposable verification record: 374 tests passed with one
  skipped, standalone refusal passed, the production build passed, HTTP E2E
  passed 88 assertions, general Chrome passed 34, and bootstrap Chrome passed
  14. The sandbox itself still cannot download the MongoDB memory-server
  binary, so no local database-backed run is claimed. Local execution using a
  supplied disposable loopback replica set is supported and refuses standalone,
  remote, or Production targets.
- No live Atlas inventory was performed for this revision. The two reported
  login attempts could cause ordinary DAL index initialization and two
  `loginEvents` writes by code inspection, but their actual live cause and
  before/after schema state remain unverified without separate authorization.
- The route inventory is static; deployed proxy authentication/network
  restrictions, cookie behavior across the actual browser topology, and secret
  provisioning still require operational verification.
- A procedural approval-reference environment variable is not itself proof of
  human approval. Production activation additionally requires independent Atlas
  host/database checks, a verified backup/restore point, least-privilege review,
  private exposure, and explicit authorization.
- MFA does not replace making the console private. Short-lived access tokens,
  attempt limits, and TOTP replay protection are not phishing-resistant hardware
  keys.
- Password hashes in temporary recovery records remain sensitive database and
  backup data until cleared/expired.

## Disposition

**Not approved for Production execution.** Keep `BOOTSTRAP_ENABLED` and
`BOOTSTRAP_EXECUTION_ENABLED` unset in Production. No Production MongoDB access,
Production secrets, Vercel modification, deployment, or PR merge is authorized
by this review. The successful CI run is verification evidence, not Production
approval; operator configuration/runbook review and any required deployment-time
verification remain separate.
