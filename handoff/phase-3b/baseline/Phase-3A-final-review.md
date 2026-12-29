# Phase 3A · Final review evidence

**12 December 2026 UTC · Local review only.** No implementation, test, configuration, patch or commit was changed during this review. No push, merge or deployment. Phase 3B has not started.

**Finding:** all 16 remaining failures were reproduced on the original backend. **All 289 previously passing tests still passed.** This does not establish that all access rules are correct: two tests returned success where the tests expected a denial, and the Admin termination test stops before it can verify session revocation. These were already true on the original code.

Review evidence: [sanitized test comparison](review-evidence.json). The patch, browser test and original handoff are in `handoff/phase-3a/`. Local paths in this report are relative to the backend workspace.

## 1. Backend failures and comparison

| Fresh full run | Files | Passed | Failed | Skipped / todo | Total | Exit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original `542be07` | 32 | 289 | 19 | 0 / 0 | 308 | 1 |
| Phase 3A `e2fd89a` | 33 | 301 | 16 | 0 / 0 | 317 | 1 |

**Transitions:** 289 pass → pass; 16 fail → fail; 3 fail → pass; 0 pass → fail; 0 removed; 9 new tests, all passed. Both full runs exited with failures. All collected backend tests ran. Failing tests can still stop before later assertions.

### How the baseline was verified

- Original: `542be07b5d89b5997c8b214aec3d878c0927ba44`, the exact parent of `e2fd89a1f7df9fdfb8a9d51493dc2be3e2504f86`. Each run used an independent Git archive, not the current working directory or a reverted copy. Only `.env.example` was excluded. All other 162 / 163 tracked files matched their Git blob IDs both before and after execution. No changes to source, fixtures or expectations were made for the comparison.
- Same lockfile, offline dependency installs with lifecycle scripts disabled, Node 22.22.3, Vitest 3.2.4 and MongoDB 6.0.27. Each run started with a clean process environment, no external database URI and runtime downloads disabled. The existing suites used fresh, per-file MongoDB instances. The new staff-access file used a fresh single-node replica set.
- Original run: 08:24:15–08:24:52 UTC. Phase 3A: 08:24:52–08:25:35 UTC. The full command in each archive was `node node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism --includeTaskLocation --reporter=json`. Additional verbose runs checked ambiguous response statuses, array orders and field differences; they are not added to the totals.
- Matched by **file, suite path and exact test title**, not by counts. For all 16, the verbatim `it(...)` source has the same SHA-256 in both revisions; the failure type and sanitized diagnostic also match. Some lines moved because of imports or other tests. The evidence file contains the 317 case transitions, exact suite paths, paired stack locations, test-source digests, per-file counts and supplementary observations. It excludes raw request/response bodies, credentials and dynamic IDs.

### All 16 failures

The two line columns point to the **first failing assertion** in the original and Phase 3A files, respectively. The result in the last column occurred on **both** revisions. The original links use the pinned GitHub commit. Phase 3A lines refer to the local commit. The route and fixture explanations come from comparing the assertions with the source, not from changing either copy and retesting.

#### `src/authorization.integration.test.ts`

| # | Exact Vitest test title | Original | 3A | First failure and affected behavior |
| ---: | --- | ---: | ---: | --- |
| 1 | ``writes: 403 `forbidden` without the permission, a 4xx validation error (never 403/5xx) with it`` | [176](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/authorization.integration.test.ts#L176) | 176 | **Evaluation writes.** Junior Moderator and Moderator received `400 bad_request` instead of `403 forbidden` on an empty `POST /api/evaluations`. The route requires `action` before it selects an action-specific permission check. Neither write succeeded. |
| 2 | ``another staff member's profile and effective permissions need the matching permission`` | [304](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/authorization.integration.test.ts#L304) | 304 | **Profile access.** Junior reading a Moderator’s profile returned **200 instead of 403**. Junior has `view:staff` by default. The earlier assertion that `/permissions/effective` rejects another staff ID passed with 400. This failure is on the profile read. |
| 3 | ``a senior mod cannot file records or evaluations about an admin, the owner, a peer or themselves`` | [334](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/authorization.integration.test.ts#L334) | 334 | **Rank hierarchy.** The first Admin-target requests to records / staff-records / evaluations returned `403 / 400 / 403`, not three 403s. The private record uses unsupported type `note`, rejected before the target check. It also lacks `occurredAt`. The loop stopped before the other target ranks. |
| 4 | ``terminating an account revokes its live sessions at once and blocks login`` | [514](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/authorization.integration.test.ts#L514) | 514 | **Termination and session revocation.** Admin `PATCH /api/staff/administration` with `remove` returned **403 instead of 200**: missing `manage:staff_termination`. Termination did not occur; this test never reached its cookie, bearer, session or re-login assertions. |

#### `src/data.integration.test.ts`

| # | Exact Vitest test title | Original | 3A | First failure and affected behavior |
| ---: | --- | ---: | ---: | --- |
| 5 | ``commendations, warnings, evaluations, training and rank/standing changes each notify the person concerned`` | [200](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/data.integration.test.ts#L200) | 201 | **Notification sequence.** Evaluation assignment returned 201. Completion updates the existing evaluation and returned **200**, but the helper defaults to **201**. The calls are at original line 213 and Phase 3A line 214. This does not show notifications failed to send. |

#### `src/evaluation-training.integration.test.ts`

| # | Exact Vitest test title | Original | 3A | First failure and affected behavior |
| ---: | --- | ---: | ---: | --- |
| 6 | ``every mutation writes an audit record with the server-derived actor`` | [315](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/evaluation-training.integration.test.ts#L315) | 315 | **Audit retrieval.** `GET /api/audit` returned 200 with `items`, not `entries`. Calling `filter` on undefined raised a `TypeError`. The test did not establish whether all actions or actor IDs were correct. |
| 7 | ``status changes and both ordering endpoints return the contract envelopes`` | [460](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/evaluation-training.integration.test.ts#L460) | 460 | **Training order.** Expected `[module2Id, moduleId, draftModuleId]`; received `[module2Id, draftModuleId, moduleId]`. Only the two supplied IDs were renumbered. The omitted draft retained order 0 and sorted before the item now at 1. |

#### `src/integration.test.ts`

| # | Exact Vitest test title | Original | 3A | First failure and affected behavior |
| ---: | --- | ---: | ---: | --- |
| 8 | ``publishes open applications and accepts submissions`` | [459](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/integration.test.ts#L459) | 461 | **Opening applications.** Expected 428 with no active published form, got `400 bad_request`. The test sends `settings` via POST, which accepts only `create-form` or `duplicate-form`. The precondition is on PATCH. Submission was not reached. |

#### `src/metrics.integration.test.ts`

| # | Exact Vitest test title | Original | 3A | First failure and affected behavior |
| ---: | --- | ---: | ---: | --- |
| 9 | ``a fresh member has finite measured zeros and NO availability markers`` | [60](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/metrics.integration.test.ts#L60) | 60 | **Profile statistics.** The same ten keys were present, but the received list was sorted alphabetically and the expected list was in declaration order. The test fails on key order, before it checks zero values or markers. |
| 10 | ``issued warnings feed actionMix and moderations; resolved requests feed tickets and response time`` | [167](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/metrics.integration.test.ts#L167) | 167 | **Ticket attribution.** `ticketsHandled` was **0 instead of 1** on the requester’s profile. An Admin resolved the request. The DTO counts by `resolvedBy`, not requester. The warning checks passed; the later response-time checks were not reached. |

#### `src/resources.integration.test.ts`

| # | Exact Vitest test title | Original | 3A | First failure and affected behavior |
| ---: | --- | ---: | ---: | --- |
| 11 | ``create with validation, edit by creator or manager only, archive by delete:calendar`` | [157](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/resources.integration.test.ts#L157) | 157 | **Calendar archive.** The Moderator creator’s `PATCH` with `archive` returned **403 instead of 200**. Archive requires `manage:calendar` even for the creator. The failure is not on hard delete. |
| 12 | ``catalog -> assignment -> own progress, with rights, views and 404s`` | [274](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/resources.integration.test.ts#L274) | 274 | **Training catalog edit.** A title-only `PATCH` returned **400** and `body.module` was undefined instead of the renamed module. Module PATCH requires a status; content edits use POST with an ID. |
| 13 | ``self-service edits are validated and persisted; editing others follows the rank hierarchy`` | [329](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/resources.integration.test.ts#L329) | 329 | **Profile updates.** PATCH and re-read both returned 200. The test expected populated values but read back empty `birthday` and `email` strings and a null `avatarUrl`. The handler accepts `birthdayVisible` and `avatar`, not the submitted `birthday`, `email` and `avatarUrl` fields. Later hierarchy assertions were not reached. |
| 14 | ``the directory never leaks secrets, and contact details are gated by permission`` | [388](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/resources.integration.test.ts#L388) | 388 | **Directory contact visibility.** The Moderator’s check for a nonempty email returned `false` instead of `true`. The Owner fixture has `email: null`; contact permission cannot supply a missing address. The preceding checks for password/hash material passed. |
| 15 | ``changelogs: structured entries persist, order is newest-first, rights enforced`` | [746](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/resources.integration.test.ts#L746) | 746 | **Changelog authorization.** Admin `DELETE /api/changelogs` returned **200 instead of 403**. The handler archives under `manage:changelog`, which Admin has. The test expects an Owner-only delete rule. This is a policy discrepancy, not a failed login. |
| 16 | ``a public submission is stored with an immutable snapshot, reviewed by an admin, and IPs stay hidden without permission`` | [789](https://github.com/LowkeyBoss/pride-portal-backend-v1/blob/542be07b5d89b5997c8b214aec3d878c0927ba44/src/resources.integration.test.ts#L789) | 789 | **Application review and privacy.** The same opening step as #8 returned **400 instead of 428**: POST does not accept `settings`. The test did not reach snapshot, review or IP-visibility checks. |

### Three original failures that now pass

These three tests **were edited during implementation**. They are not evidence of three independent production fixes. The unchanged 16 above are separate.

| Original location | Exact test title | Change in Phase 3A |
| --- | --- | --- |
| `src/integration.test.ts:72` | `rejects bad passwords, unknown users, and inactive accounts` | The original API returned 401, not 423. The test now checks `401 account_disabled` and no session cookie. |
| `src/integration.test.ts:191` | `enforces rank ceilings and owner-only permissions` | The original creation request returned 400 instead of 201 for the wrong join-date format. The fixture uses `MM-DD-YYYY` and a fresh temporary password. |
| `src/data.integration.test.ts:475` | `409: duplicate unique values are conflicts, and a repeated vote is refused` | The same date-format error blocked creation. The corrected fixture supplies its own credential and checks the credential-free receipt before testing conflicts. |

### What the regression evidence supports

| Area | Positive evidence | Limit |
| --- | --- | --- |
| Authentication and password handling | The five staff ranks passed first login, mandatory replacement, rejection of the retired password and new login. Invalid identities, wrong credentials, password reuse, concurrent rotation and salted-hash checks passed. | No external OAuth or deployed login was tested. The transaction checks used a replica set, not the non-atomic standalone fallback. |
| Authorization | The no-override permission sets and assignable ranks matched between commits: 183 keys × 5 ranks, 0 differing cells. The permission unit suite passed 12/12. The read matrix and server-side pending-password denials passed. | The authorization integration suite is **9 passed / 4 failed**. #2 and #15 are successful operations where denials were expected. #1, #3, #4 and #11 also involve authorization or validation order. Unchanged policy is not proof the policy is correct. |
| Staff creation | The new staff-access suite passed 9/9. Four UI creations, duplicate checks, rank ceilings, the pending flag and receipt-only response all passed. | Password echo removal is an intentional contract change. Compatibility is established for the reviewed frontend patch, not arbitrary older consumers. |
| Sessions | The session suite passed 17/17 on both revisions; the new tests also checked updated cookies, old sessions and credential versions after password change. | #4 does not prove revocation after Admin termination. Independent session tests cannot fill that exact gap. |

**New backend tests:** `src/staff-access.integration.test.ts` ran one first-login and permissions case for each of the five ranks, plus four cases covering unknown/missing credentials and anonymous access, incomplete identities, invalid creation inputs, and rank/duplicate/Owner protection. These nine cases did not exist on the parent.

**Execution limits:** no backend tests were skipped, pending or marked todo. The original full frontend baseline timed out; only the 78 targeted pre-change tests were confirmed passing. The completed Phase 3A frontend run recorded 281 passes, 0 failures and 2 skips out of 283: `tests/permissions.integration.test.mjs` and `tests/staff-persistence.integration.test.mjs` require an opt-in PostgreSQL test database. No external database was supplied. This review reran the 12 new frontend tests (12/12), both production-mode builds and the five-rank browser flow, not the entire frontend suite. Production verification workflows were not run.

## 2. Frontend patch

**Repository:** `LowkeyBoss/staff-portal-dev-v1` · [current `main` at the review check](https://github.com/LowkeyBoss/staff-portal-dev-v1/commit/17b80b96a7df3da76c0e03c99d4c3ae2027c129a): `17b80b96a7df3da76c0e03c99d4c3ae2027c129a`. This is the exact patch base. Git tree: `da812f3b2e53cc95ba48af98fc8a4ac13dfe2ea5`.

**Delivery:** `handoff/phase-3a/staff-portal-dev-v1.patch`. SHA-256: `89a5f7f8a6d39f50f6945eda465a8daabcb712453df109a0dc2f02c3081b5d06`. The 87,046-byte patch contains 10 modified and 3 added files. It is a handoff artifact, not a frontend branch, commit, push or deployment.

**Applicability:** the original clean source snapshot contained 341 of 343 Git blobs. Only `.env.example` and `artifacts/backend-contract-report.json` were excluded. The 341 files matched the current GitHub tree. I also reconstructed the complete 343-path index from remote Git metadata in temporary storage. Its tree ID matched `main` before and after the checks. Both `git apply --check --no-index --whitespace=error-all` on the snapshot and `git apply --check --cached --whitespace=error-all` on the full index exited **0 with no warnings**. These were dry runs. No patch was applied during this review.

All 10 original file IDs matched the patch preimages, all 3 new paths were absent, and all 13 resulting file IDs matched the previously patched, tested copy. The remaining source files were unchanged. If `main` moves, this finding is not transferable to the new revision without another check.

| Status | Exact frontend path |
| --- | --- |
| Modified | `src/app/(portal)/dashboard/management/page.tsx` |
| Modified | `src/app/login-client.tsx` |
| Modified | `src/components/layout/app-shell.tsx` |
| Modified | `src/components/layout/password-gate.tsx` |
| Added | `src/lib/new-staff.ts` |
| Modified | `src/lib/types.ts` |
| Modified | `src/providers/auth-provider.tsx` |
| Modified | `src/services/api/auth.ts` |
| Modified | `src/services/api/staff.ts` |
| Modified | `src/services/mock/staff.ts` |
| Modified | `src/services/types.ts` |
| Added | `tests/first-login.behavior.test.mjs` |
| Added | `tests/local-staff-creation.test.mjs` |

**Compatibility established for the tested flows:** clean local production-mode builds passed (backend Next.js 16.3.8; frontend Next.js 16.3.5). The browser used that frontend source and backend `e2fd89a` over isolated HTTPS, not mocks or the deployed sites. Username login, cookie/session confirmation, the first-login screen, password change, effective permissions, dashboard entry and refresh, local staff creation, rank boundaries and logout worked together. This does **not** certify all API operations or summary data rendering.

Associated files: browser test (`handoff/phase-3a/verify-local-browser.cjs`), handoff and isolated rerun instructions (`handoff/phase-3a/README.md`), [sanitized comparison, patch hashes and browser observations](review-evidence.json).

## 3. Backend commit and publication status

- Branch `arena/2ed9d5cb-pride-portal-backend-v1` points to `e2fd89a1f7df9fdfb8a9d51493dc2be3e2504f86`, one local commit on `542be07b5d89b5997c8b214aec3d878c0927ba44`. `git diff --check` passed; the index and tracked working files match HEAD.
- All intended backend implementation, contract, fixture and test files are in the commit: **14 files, 556 insertions, 175 deletions**. No unrelated change was identified in the reviewed diff. No permission catalog, database schema/index, package, workflow, deployment configuration, Phase One document or frontend source was committed. The handoff files are separate.
- **Not pushed or deployed.** `git ls-remote --refs origin` returned 11 refs; the working branch was absent and none pointed to `e2fd89a`. GitHub backend `main` still matched the parent. Its latest recorded push was 2 October, before the 12 December local commit. Vercel metadata showed the latest promoted production revisions as backend `542be07` and frontend `17b80b9`; even the latest backend deployment record of any state predates this commit. These were read-only metadata checks, not application requests.

| Included files | Purpose |
| --- | --- |
| `src/app/api/auth/login/route.ts`, `src/app/api/auth/discord/callback/route.ts`, `src/app/api/auth/session/route.ts`, `src/app/api/auth/password/route.ts` | Staff identity validation, limited pending session, password and session rotation. |
| `src/app/api/staff/route.ts` | Local creation, optional Discord pair, validation, authority checks, audit and receipt. |
| `src/lib/auth.ts`, `src/lib/services.ts`, `src/lib/staff-dto.ts` | Common password and identity rules, permission resolution, lifecycle audit helper and pending identity projection. |
| `src/test-harness.ts`, `src/staff-access.integration.test.ts`, `src/integration.test.ts`, `src/data.integration.test.ts` | Isolated replica-set support, regression tests and updated fixtures/expectations. |
| `FRONTEND_BACKEND_INTEGRATION.md`, `scripts/arena-verify.mjs` | Scoped contract documentation and adaptation of the existing manual gate check to the no-echo receipt. That manual workflow was **not run**. |

## 4. Five-rank account evidence

The browser harness (`handoff/phase-3a/verify-local-browser.cjs:72`) created a fresh local replica set, required an empty staff collection, inserted one synthetic Owner, and created the other staff through the actual UI. Each rank used a separate browser context and its own login. The separate backend suite (`src/staff-access.integration.test.ts:25`) used another disposable replica set, not a persistent database.

| Rank | Disposable username | Creation path | Sign-in, replacement, rejection of old password, re-login and sign-out | Management |
| --- | --- | --- | --- | --- |
| Owner | `test.owner` | Empty database only | Pass | Add Staff; cannot create Owner |
| Admin | `test.admin` | Owner via UI | Pass | Add Staff; cannot create Admin or Owner |
| Senior Moderator | `test.senior_moderator` | Admin via UI | Pass | Restricted |
| Moderator | `test.moderator` | Admin via UI | Pass | Restricted |
| Junior Moderator | `test.junior_moderator` | Admin via UI | Pass | Restricted |

The 08:29:19–08:30:05 UTC Chromium 143.0.7499.0 rerun used two loopback-mapped HTTPS origins only and finished with **5 staff accounts, 5 distinct temporary credentials replaced, 1 non-archived Owner, 4 creation audits, 5 password-change audits, 0 active sessions and 0 uncaught page errors** before teardown. Temporary MongoDB files were gone at exit. No reusable credentials from these accounts were retained. The checks also covered salted password hashes, a receipt containing only `staff` and `modId`, no passwords in browser storage, and `Secure`, `HttpOnly`, `SameSite=None` session cookies. The older unrelated test suites use their own isolated fixture databases, not this roster.

- **No General User or General Test account** was created. No production account, including an existing Owner, was accessed, created, reset or modified.
- The unchanged unique partial index (`src/db/mongo.ts:113`) allows **at most one non-archived Owner**; disabling a non-archived Owner does not free that slot. Assignable ranks (`src/lib/permissions.ts:526`) exclude Owner. Both creation (`src/app/api/staff/route.ts:105`) and rank changes (`src/app/api/staff/administration/route.ts:60`) enforce it. Attempts to create a second Owner were denied in isolation. This verifies code and local behavior, not the contents or indexes of production.

## 5. Dashboard summary limitation

1. **Caller:** the original frontend [Dashboard component in `src/app/(portal)/dashboard/page.tsx`](https://github.com/LowkeyBoss/staff-portal-dev-v1/blob/17b80b96a7df3da76c0e03c99d4c3ae2027c129a/src/app/%28portal%29/dashboard/page.tsx#L30-L53) calls `dashboardService.getSummary(user.id)` at line 33. The page requires `view:dashboard` at line 24. Its heading can render from the authenticated identity even when the statistics area shows `ErrorState` at line 53.
2. **Blocker:** [src/services/index.ts:65](https://github.com/LowkeyBoss/staff-portal-dev-v1/blob/17b80b96a7df3da76c0e03c99d4c3ae2027c129a/src/services/index.ts#L65) selects `unavailableService<DashboardService>("dashboardService")` in production mode. [src/services/unavailable.ts:10](https://github.com/LowkeyBoss/staff-portal-dev-v1/blob/17b80b96a7df3da76c0e03c99d4c3ae2027c129a/src/services/unavailable.ts#L10) throws `ApiError(501, …, "not_implemented")` **in the browser before a summary request is sent**. This is not a 501 response from the backend.
3. **Server:** GET /api/dashboard/summary (`src/app/api/dashboard/summary/route.ts:49`) checks the signed-in actor and `view:dashboard`. Its response (`src/app/api/dashboard/summary/route.ts:136`) has `generatedAt` and six panels: staff, evaluations, training, calendar, announcements and activity. Each panel has `name`, `ok` and `data`, which may be null on failure. Local API tests returned 200 after rotation. That status alone does not prove all panel data is available.
4. **Classification:** pre-existing missing production adapter **and** an unresolved data-contract mismatch, not introduced by Phase 3A. The page, service binding, unavailable proxy and backend route were unchanged. The [original flat DashboardSummary contract](https://github.com/LowkeyBoss/staff-portal-dev-v1/blob/17b80b96a7df3da76c0e03c99d4c3ae2027c129a/src/services/types.ts#L295-L310) is also byte-identical in the tested patch. Active accounts do not measure online presence; all-time completion counts do not establish quarterly completions; overall training progress is not a per-user result. The staff panel also caps birthdays at 10, not a guaranteed total for the period.
5. **Later, only if authorized:** agree on field meanings, audience and privacy rules; decide which metrics to compute server-side or omit; connect an authenticated adapter with validated mapping and per-panel error handling. Test real data, empty and partial panels, rank access and pending-password denial. Do not invent missing values. **No summary fix was made.**

## 6. Security and operational boundary

**Authorization remains server-side.** Actor resolution and permission checks (`src/lib/auth.ts:249`) validate the session, real staff identity, account state and version. A pending real account gets no effective permissions. The backend gate (`src/lib/auth.ts:351`) denies protected routes before their data handlers run, including for Owner. Among authenticated operations, only session inspection, renewal, own password change and logout remain available while pending. The pending projection (`src/lib/staff-dto.ts:205`) contains only `id`, `rank`, `accountStatus`, `tokenVersion` and `mustChangePassword` in `user`.

For **each rank**, the API suite (`src/staff-access.integration.test.ts:96`) asserted `permissions: []` and `403 password_change_required` on `GET /api/dashboard/summary`, `GET /api/permissions/effective`, `GET /api/staff`, `GET /api/settings` and `POST /api/staff`. The browser did not request protected data before replacement. Afterward, the observed order was password change → session check → effective permissions. The API gave 401 for anonymous summary access, 403 while replacement was due and 200 after replacement. The server rejected the old sessions and passwords. This is evidence for the exercised paths, not a guarantee about every possible deployment or policy.

**No production database or deployed app was contacted.** No persistent staff, Owner, permission, environment-variable or deployment settings were changed. Test account and grant writes were confined to disposable databases; build and test variables were process-local. Remote activity during the review was read-only: repository and deployment metadata checks. No additional implementation work, commit, push, merge, deployment or Phase 3B action was taken.

**Evidence SHA-256** (`review-evidence.json`): `6de65400e7f8695ce5293634bcf1d3febac5a1dd9b48a3e7f2245c612015657a`.
