# Phase 3A · Staff sign-in and local accounts

**12 December 2026 UTC · Local verification passed for all five staff ranks. Not a production sign-off.** The frontend changes are delivered separately and have not been applied to the remote frontend repository. The broader backend suite still has 16 failures that were present before this work.

## Delivery

| Component | Where to review it |
| --- | --- |
| Backend | `LowkeyBoss/pride-portal-backend-v1` · local commit `e2fd89a1f7df9fdfb8a9d51493dc2be3e2504f86` on `arena/2ed9d5cb-pride-portal-backend-v1`, based on `542be07b5d89b5997c8b214aec3d878c0927ba44`. See the [integration contract](../../FRONTEND_BACKEND_INTEGRATION.md) and [isolated regression suite](../../src/staff-access.integration.test.ts). |
| Frontend | [Apply-ready source and test patch](staff-portal-dev-v1.patch) for `LowkeyBoss/staff-portal-dev-v1` at `17b80b96a7df3da76c0e03c99d4c3ae2027c129a`. 13 files: 11 source files and two test files. Applied to a clean copy of the verified 341-file snapshot; **all resulting `src` and `tests` files matched the tested copy byte for byte**. |
| Browser verification | [One-shot, local-only test](verify-local-browser.cjs) using real builds, real HTTPS cookies, Chromium and a newly created single-node MongoDB replica set. No deployed service or existing database is a test input. |

The session is bound to the backend branch. The frontend patch, browser test and this report are workspace handoff files, **not** part of the backend commit. No second branch or frontend commit was created. Nothing was pushed, merged or deployed. The earlier Phase One documents were not staged or edited.

Frontend patch SHA-256: `89a5f7f8a6d39f50f6945eda465a8daabcb712453df109a0dc2f02c3081b5d06`.

## What changed

1. **Sign-in uses the assigned staff username.** The backend normalizes the username, not the password. Unknown ranks and incomplete staff identity state no longer acquire a fallback rank. Disabled and terminated accounts remain blocked. Discord login still depends on an existing eligible link; it does not create an account or assign a role. No external OAuth flow was exercised.
2. **First login no longer deadlocks.** The backend had correctly refused protected API calls while a password change was due, but the frontend required effective permissions before showing the change form. A pending session now returns a minimal staff identity and no grants. Both the login page and protected routes show only password replacement and sign-out. No protected profile, permissions, settings or notification requests are needed to reach that form.
3. **Password replacement is confirmed by the server.** The change checks the current credential and rejects reuse, including changes consisting only of outer padding. It updates the salted hash, clears the flag, advances the token version, revokes other sessions, refreshes the current cookies and records an audit. Two simultaneous changes produced one success. The frontend re-reads the session and verifies matching effective access before mounting portal content. The account, session and audit writes share a transaction on replica sets. The repository's existing standalone Mongo fallback is not atomic.
4. **Local staff creation requires no Discord or email.** `POST /api/staff` requires `create:staff` plus an assignable lower rank. It validates the normalized username, display name, pronouns, time zone, `MM-DD` birthday, optional integer birth year, non-future `MM-DD-YYYY` staff join date and temporary password. Discord fields are either absent together or provided as a pair. The API never assigns Owner. No role catalog, schema or index changes were made.
5. **The credential stays with the issuer.** Add Staff generates a fresh 24-character temporary password with Web Crypto. After the `201 { staff, modId }` receipt, the issuer can reveal it in the same dialog for private handoff. Closing discards that view. The API does not return the password, and the UI does not put it in the roster, web storage or an automatic clipboard operation. The account, initial history, activity and creation audit are written together on a replica set. If the result is uncertain, check the roster and audit before retrying; do not create a duplicate or reset an existing account.

## Five-rank evidence

These are **disposable test usernames**, not accounts available for later login. The Owner fixture was inserted only into an empty, newly created test database. No existing Owner was inspected, replaced, archived or reset. The remaining four accounts were created through the actual Add Staff UI without contact data. Each rank signed in separately; no impersonation or role switch substituted for login.

| Staff rank | Synthetic username | Created by | First change, dashboard refresh, old password rejected, new sign-in, logout | Default management result |
| --- | --- | --- | --- | --- |
| Owner | `test.owner` | Empty-database fixture | Pass | Add Staff enabled; no Owner option |
| Admin | `test.admin` | Owner | Pass | Add Staff enabled; no Owner or Admin option |
| Senior Moderator | `test.senior_moderator` | Admin | Pass | Restricted; no Add Staff control |
| Moderator | `test.moderator` | Admin | Pass | Restricted; no Add Staff control |
| Junior Moderator | `test.junior_moderator` | Admin | Pass | Restricted; no Add Staff control |

The final browser run verified anonymous and pending deep links, incorrect login, sign-out while pending, password confirmation, credential rotation, `Secure`/`HttpOnly`/`SameSite=None` session cookies and the post-change order **password → session → effective permissions**. The API suite additionally checked pending reads/writes, malformed data, rank ceilings, duplicate usernames, exact default effective sets, rejected stale cookies and bearer credentials, and audit attribution.

**Before teardown:** five distinct temporary credentials replaced, exactly one Owner, four `staff.created` audits, five `auth.password_changed` audits, zero active sessions and zero uncaught page errors. The temporary databases and browser contexts were closed and removed. No reusable credentials are included.

**Dashboard limit:** the authenticated page and management access were verified. `GET /api/dashboard/summary` returned 200 in the backend tests, but the frontend production-mode `src/services/index.ts` still routes `dashboardService` to its unavailable adapter (501). This is not a claim that live dashboard summary data renders.

## Test ledger

| Check | Result |
| --- | --- |
| Backend, pre-change, with MongoDB | 289 passed / 19 failed / 0 skipped (308 total) |
| Backend, post-change, with MongoDB | **301 passed / 16 failed / 0 skipped** (317 total); all 190 non-integration tests passed |
| Included backend staff-access and session suites | **9/9** and **17/17** passed |
| Frontend, post-change | **281 passed / 0 failed / 2 skipped** (283 total), including **12/12** new tests. Skips: opt-in legacy PostgreSQL integrations. The initial full baseline timed out; only the targeted 78-test frontend baseline was established. |
| Lint, typecheck and production build | Passed on both projects. Frontend emitted the existing Next.js middleware deprecation warning. |
| Browser | **5/5 ranks** on production-mode builds using Node 22, Chromium 143.0.7499.0, MongoDB 6.0.27, and two loopback-mapped HTTPS `.test` origins. |

The three resolved baseline failures were stale test expectations: the inactive-account 401 contract and two creation fixtures using the wrong join-date format. Creation assertions now also require a receipt without credentials. The optional legacy `scripts/arena-verify.mjs` gate check was aligned with the receipt and syntax-checked only; the live workflow was not run.

### Remaining backend failures — all observed before Phase 3A

| Suite | Count | Failing expectations |
| --- | ---: | --- |
| `authorization.integration.test.ts` | 4 | Write permission matrix, another profile/effective permissions, senior hierarchy and Admin termination |
| `data.integration.test.ts` | 1 | Evaluation completion status in the notification sequence |
| `evaluation-training.integration.test.ts` | 2 | Audit response shape and ordering response |
| `integration.test.ts` | 1 | Public application submission |
| `metrics.integration.test.ts` | 2 | Empty statistics and measured ticket/response metrics |
| `resources.integration.test.ts` | 6 | Calendar archive, training catalog, profile edits, contact visibility, changelog rights and public submission |

These are test observations, not a determination that every test or every endpoint is correct. No unrelated permissions were broadened, and none of these failures were skipped or reclassified as passing.

## Reproduce locally only

Use disposable, clean source copies with no `.env*` files except an inert `.env.example`, no deployment configuration, and **no external database or authentication variables**. Use Node 22, the locked dependencies, OpenSSL, `playwright-core@1.57.0`, a local Chromium executable and a compatible local `mongod`. Do not point the integration harness at a shared database. Some older test files can drop the database they are given.

For review, set `BACKEND` to this workspace, `FRONTEND` to a separate clean frontend copy at the exact revision above, and `KIT` to the handoff directory. Check the patch **in the frontend copy**, not the backend. Stop if the revision or patch check differs.

```sh
KIT="$BACKEND/handoff/phase-3a"
git -C "$FRONTEND" apply --check --whitespace=error-all "$KIT/staff-portal-dev-v1.patch"
# Only in the disposable frontend copy, after the check succeeds:
git -C "$FRONTEND" apply --whitespace=error-all "$KIT/staff-portal-dev-v1.patch"
```

Use `npm ci --ignore-scripts --no-audit --no-fund` in each clean copy. Run `npm run lint`, `npm run typecheck` and `npm run build` there, setting `NEXT_PUBLIC_API_URL=https://api.pride-backend.test` **during the frontend build** and disabling telemetry. Leave `TEST_DATABASE_URL` unset. Frontend targeted tests: `node --test tests/first-login.behavior.test.mjs tests/local-staff-creation.test.mjs`.

For the isolated backend and browser checks, set `MONGOD` and `CHROMIUM` to the local executables, `TOOL_MODULES` to a separate `node_modules` containing Playwright Core and `TEST_HOME` to an empty disposable directory. Adjust the version to the installed MongoDB binary. Use a compatible OS or provide only the required local runtime libraries. A skipped MongoDB suite is not a verified result.

```sh
cd "$BACKEND"
env -i PATH="$PATH" HOME="$TEST_HOME" NEXT_TELEMETRY_DISABLED=1 \
  MONGOMS_SYSTEM_BINARY="$MONGOD" MONGOMS_VERSION=6.0.27 MONGOMS_RUNTIME_DOWNLOAD=false \
  npm test -- --maxWorkers=1 --no-file-parallelism src/staff-access.integration.test.ts

env -i PATH="$PATH" HOME="$TEST_HOME" NEXT_TELEMETRY_DISABLED=1 \
  MONGOMS_SYSTEM_BINARY="$MONGOD" MONGOMS_VERSION=6.0.27 MONGOMS_RUNTIME_DOWNLOAD=false \
  NODE_PATH="$TOOL_MODULES" CHROMIUM_PATH="$CHROMIUM" \
  node "$KIT/verify-local-browser.cjs" "$BACKEND" "$FRONTEND"
```

**Stop here.** No persistent provisioning, production access, environment changes or deployment were performed in Phase 3A. The frontend repository still needs its own approved review and commit. Dashboard data wiring, permission and privacy discrepancies, account recovery/lifecycle, audit envelopes, training and any later phase remain separate work.
