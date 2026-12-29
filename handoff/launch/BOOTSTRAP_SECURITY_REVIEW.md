# Bootstrap security review — implementation handoff

Review date: 2026-12-29 (UTC). Scope: feature-branch code only. This is not a
Production security certification or approval.

## Reviewed controls

1. **Default denial:** All three bootstrap API operations return the standard
   404 unless `BOOTSTRAP_ENABLED` and an operator approval reference are set.
   The private page also renders a disabled state. The execution write switch is
   separate and remains unset. CI and standalone-production writes are refused
   except for the fixed, credential-free loopback disposable-browser binding
   documented in `docs/bootstrap.md`; hosted CI writes remain refused.
   `src/routes.test.ts` checks that no other route was added as a bootstrap
   exception.
2. **Read-only planning:** `planInitialization()` does not use `getDb()`, DAL
   initialization, `ensureIndexes()`, `ensureCatalogIndexes()`, inserts,
   updates, deletes, or `createIndex`. It lists catalogs/indexes, counts
   documents, and reads projected Owner metadata only. Tests and a code review
   are required because a disabled route is not proof of planner safety.
3. **Reconciliation:** Name-sensitive index comparison identifies missing and
   conflicting indexes; catalog comparison identifies unexpected collections;
   plan data identifies unexpected non-system collections and non-exempt
   document counts. Existing active or archived Owners block automatic creation.
4. **MFA:** Secrets are base32-decoded with canonical validation, consumed bits
   are masked, TOTP permits one adjacent 30-second step, and accepted steps are
   bound to runs and cannot be replayed for incomplete attempts. Access tokens
   are HMAC-bound to target fingerprint, expiration, and a random server
   purpose; they do not grant ordinary portal sessions.
5. **Browser/API binding:** Bootstrap access requires an allowed or same origin
   and a non-simple custom header on mutations. The access cookie is host-only,
   HttpOnly, Secure in production, and SameSite=Strict. Password entry stays in
   the private same-origin console and is not accepted as a shell/Postman flow.
6. **Credentials:** Password validation requires 24–200 characters including
   letters and numbers; confirmation and normalized unique identity checks are
   enforced. scrypt hashing is reused without changing `scripts/seed.mjs`.
7. **Durability/concurrency:** Prepared/running/completed/failed run state is
   persisted. Leases use compare-and-set with a five-minute recovery window.
   Owner creation and run completion use a mandatory transaction with snapshot
   reads and majority writes. Standalone MongoDB and non-transactional fallback
   are refused. The active Owner unique partial index remains a race guard.
8. **Non-disclosure:** Errors do not return stack traces, URIs, credentials,
   TOTP secrets, password hashes, or raw driver messages. Unexpected failures
   log only a fixed category/timestamp record.

## Residual risks / blockers

- Real-browser and disposable-MongoDB behavior is not yet established in this
  sandbox. The two integration files compile but were skipped because the
  MongoDB binary download is blocked. CI must execute them against its existing
  disposable loopback replica set; local execution using a supplied disposable
  loopback replica set is also supported and refuses standalone, remote, or
  Production targets.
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
by this review. A merge-ready PR still needs actual full-suite and real-browser
verification, plus the operator configuration/runbook review in
`docs/bootstrap.md`.
