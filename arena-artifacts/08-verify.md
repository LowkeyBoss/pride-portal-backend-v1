# Backend HTTP verification — stage `pre`

Backend `http://127.0.0.1:3000` · origin `https://staff-portal-dev-v1.vercel.app` · 2026-10-02T14:31:55.621Z

**152 PASS · 9 FAIL · 0 BLOCKED**



## authentication

| result | id | check | detail |
|---|---|---|---|
| PASS | A0 | every synthetic account can sign in (cookie + CSRF issued) | owner,admin,senior,mod,junior |

## owner-bootstrap

| result | id | check | detail |
|---|---|---|---|
| PASS | O1 | the seeded Owner has a live session |  |
| PASS | O2 | the Owner's rank is `owner` | owner |
| PASS | O3 | the Owner is active | active |
| PASS | O4 | the Owner's password is not returned by any endpoint | password absent from the profile response |
| PASS | O5 | exactly one active Owner exists in the roster | 1 active owner(s) |
| PASS | O6 | the Owner holds the full permission set | 183 |
| PASS | O7 | Owner-only operations are available (permission manager) |  |

## auth-flow

| result | id | check | detail |
|---|---|---|---|
| PASS | A1 | GET /auth/session identifies the Owner | rank=owner id=staff_baf59105920d0dbc388385a9 |
| PASS | A2 | session payload carries the complete staff member (id/modId/rank/status) |  |
| PASS | A3 | GET /permissions/effective returns the full contract envelope | impersonating,impersonationMode,impersonationId |
| PASS | A4 | owner effective permissions are the complete catalog | 183 permissions |
| PASS | A5 | permission catalog groups are populated (manager UI source) |  |
| PASS | A6 | protected endpoint GET /staff works with the session cookie | 9 staff |
| PASS | A7 | CSRF-protected mutation (POST /changelogs) succeeds | HTTP 201 {"entry":{"id":"chg_1e429cc2cd71aa5344c72b8a","title":"Arena Test CSRF marker 2026-10-02","category":"changed","descript |
| PASS | A8 | invalid credentials are rejected with 401 invalid_credentials | HTTP 401 invalid_credentials |
| PASS | A9 | a login without a password is a 400 bad_request, not a 500 | HTTP 400 |
| PASS | A10 | session renewal is confirmed with ok:true + new expiry + tokenVersion | HTTP 200 |
| INFO | A10b | renewal rotated the access token (cookie refreshed) | yes |
| FAIL | A11 | token rotation (Owner-only) returns a numeric tokenVersion | HTTP 403 |
| FAIL | A12 | rotating tokenVersion invalidates the previous session credential | HTTP 200 authenticated=true |
| PASS | A13 | the re-issued session works against the protected snapshot endpoint | HTTP 200 |
| PASS | A14 | a terminated account cannot sign in | HTTP 401  |
| PASS | A15 | an account can be disabled (Owner) | HTTP 200 {"ok":true} |
| PASS | A16 | a disabled account cannot sign in | HTTP 401 |
| PASS | A17 | an existing session of a disabled account is rejected immediately | HTTP 401 |
| PASS | A18 | the disabled account is restored (no leftover state) | HTTP 200 |
| PASS | A19 | the restored account signs in again | HTTP undefined |
| PASS | A20 | Owner can create a staff account (POST /staff returns staff/modId/tempPassword) | HTTP 201 {"staff":"staff_c2789ff0ee09e17d4c47c84f","modId":"PH-0010","tempPassword":"Gate1-98cgx"} |
| PASS | A21 | the new account's first login reports mustChangePassword=true | HTTP undefined |
| PASS | A22 | mutations are refused while a password change is required | HTTP 403 password_change_required |
| PASS | A23 | reads are refused too while the password gate is set | HTTP 403 password_change_required |
| PASS | A24 | the password change clears the gate | HTTP 200 {"ok":true,"csrfToken":"LDP22JGGYi1j2iMfh8ag8Ph4xAHasds8","tokenVersion":2,"tokenExpiresAt":"2026-10-02T15:30:59.702Z"," |
| PASS | A25 | after the rotation the same account can mutate its own profile | HTTP 200 {"staff":{"id":"staff_c2789ff0ee09e17d4c47c84f","modId":"PH-0010","discordId":"717909514568960","discordUsername":"arena |
| PASS | A25b | the gate did not silently grant a permission the rank lacks |  |
| PASS | A26 | logout is confirmed and clears the cookies | HTTP 200 setCookies=2 |
| PASS | A27 | the cleared cookies are expired (Max-Age=0) | ph_session,ph_csrf |
| PASS | A28 | after logout the session is authenticated:false (server-side revocation) | HTTP 200 {"authenticated":false,"user":null} |
| PASS | A29 | a protected endpoint rejects the revoked credential | HTTP 401 |
| PASS | A30 | GET /auth/sessions lists the caller's sessions with current/tokenVersion | 5 sessions |
| PASS | A31 | a specific other session can be revoked | HTTP 200 |
| PASS | A32 | the revoked session disappears from the list | 5 -> 4 |
| PASS | A33 | login history records real sign-in events with success flags | 21 rows |
| PASS | A34 | the Bearer credential also authorizes protected reads | HTTP 200 |

## authorization

| result | id | check | detail |
|---|---|---|---|
| PASS | Z-/api/audit | Owner reads the audit log | HTTP 200  |
| FAIL | Z-/api/audit | Admin reads the audit log | HTTP 403 forbidden |
| PASS | Z-/api/audit | Senior Mod may not read the audit log | HTTP 403 forbidden |
| PASS | Zc-/api/audit | Senior Mod may not read the audit log — denial carries code | forbidden |
| PASS | Z-/api/audit | Junior Mod may not read the audit log | HTTP 403 forbidden |
| PASS | Zc-/api/audit | Junior Mod may not read the audit log — denial carries code | forbidden |
| PASS | Z-/api/permissions | Owner opens the permission manager | HTTP 200  |
| PASS | Z-/api/permissions | Admin may view permissions | HTTP 200  |
| PASS | Z-/api/permissions | Admin may NOT change permissions (Owner-only) | HTTP 403 forbidden |
| PASS | Zc-/api/permissions | Admin may NOT change permissions (Owner-only) — denial carries code | forbidden |
| PASS | Z-/api/staff-records | Junior may not read internal records | HTTP 403 forbidden |
| PASS | Zc-/api/staff-records | Junior may not read internal records — denial carries code | forbidden |
| PASS | Z-/api/records | Junior may not file records (create:records is senior+) | HTTP 403 forbidden |
| PASS | Zc-/api/records | Junior may not file records (create:records is senior+) — denial carries code | forbidden |
| PASS | Z-/api/records | Senior may file a record about a junior | HTTP 201 |
| PASS | Z-/api/records | Nobody files records about themselves | HTTP 403 forbidden |
| PASS | Zc-/api/records | Nobody files records about themselves — denial carries code | forbidden |
| PASS | Z-/api/records | Senior cannot file records about an Admin (rank ceiling) | HTTP 403 forbidden |
| PASS | Zc-/api/records | Senior cannot file records about an Admin (rank ceiling) — denial carries code | forbidden |
| PASS | Z-/api/analytics | Junior may not read analytics (view:analytics is moderator+) | HTTP 403 forbidden |
| PASS | Zc-/api/analytics | Junior may not read analytics (view:analytics is moderator+) — denial carries code | forbidden |
| PASS | Z-/api/analytics | Moderator may read analytics | HTTP 200  |
| PASS | Z-/api/admin/sessions | Junior may not list admin sessions | HTTP 403 forbidden |
| PASS | Zc-/api/admin/sessions | Junior may not list admin sessions — denial carries code | forbidden |
| PASS | Z-/api/admin/sessions | Admin may list admin sessions | HTTP 200  |
| PASS | Z-/api/staff | Junior may not create staff (hidden action, server-side) | HTTP 403 forbidden |
| PASS | Zc-/api/staff | Junior may not create staff (hidden action, server-side) — denial carries code | forbidden |
| PASS | Z-/api/staff | Moderator may not create staff | HTTP 403 forbidden |
| PASS | Zc-/api/staff | Moderator may not create staff — denial carries code | forbidden |
| PASS | Z-/api/staff | Senior Mod may not create staff | HTTP 403 forbidden |
| PASS | Zc-/api/staff | Senior Mod may not create staff — denial carries code | forbidden |
| PASS | Z-/api/staff | Admin may not create an Owner (assignable-rank ceiling) | HTTP 403 forbidden |
| PASS | Zc-/api/staff | Admin may not create an Owner (assignable-rank ceiling) — denial carries code | forbidden |
| PASS | Z-/api/evaluations | Junior reads their own evaluations | HTTP 200  |
| PASS | Z-/api/evaluations | Moderator reads their own evaluations | HTTP 200  |
| PASS | Z-/api/staff/administration | Junior may not change standings | HTTP 403 forbidden |
| PASS | Zc-/api/staff/administration | Junior may not change standings — denial carries code | forbidden |
| PASS | Z-/api/staff/administration | Moderator may not change standings | HTTP 403 forbidden |
| PASS | Zc-/api/staff/administration | Moderator may not change standings — denial carries code | forbidden |
| PASS | Z-/api/staff/administration | Senior may not change standings (manage:staff_standing is admin+) | HTTP 403 forbidden |
| PASS | Zc-/api/staff/administration | Senior may not change standings (manage:staff_standing is admin+) — denial carries code | forbidden |
| PASS | Z-ceiling | Admin cannot administer the Owner (rank ceiling, server-side) | HTTP 403 |
| PASS | Z-self | the Owner cannot administer their own account | HTTP 403 |
| PASS | Z-5xx | no denied read produces a 5xx | 0 server errors |
| PASS | Z-ovr-set | Owner can grant a user-scoped override with If-Match | HTTP 200 {"overrides":[{"id":"perm_ff565e5499a23915ae8bc909","scope":"rank","target":"moderator","permission":"view:records_priva |
| PASS | Z-ovr-effect | the granted permission appears in the target's effective set | before=false after=true |
| FAIL | Z-ovr-del | the override can be removed again (no leftover grant) | HTTP 409 |
| FAIL | Z-ovr-revert | effective permissions revert after deletion |  |
| PASS | Z-owner-only | Owner-only permissions are refused even when granted by the Owner | HTTP 403 forbidden |

## impersonation

| result | id | check | detail |
|---|---|---|---|
| PASS | I1 | Owner can start read-only impersonation | HTTP 200 {"ok":true,"impersonating":{"id":"staff_732e2b87d2207b76e7d470a1"},"impersonationMode":"read_only"} |
| PASS | I2 | effective permissions reflect the impersonated identity | {"impersonating":"yes","mode":"read_only","invalid":false} |
| PASS | I3 | read-only impersonation strips management permissions (rank ceiling + read-only) | 34 permissions |
| PASS | I4 | writes are refused while impersonating read-only | HTTP 403 impersonation_read_only |
| FAIL | I5 | the audit trail records the actor AND the impersonated identity | no impersonation audit row |
| PASS | I6 | impersonation can be stopped | HTTP 200 |
| PASS | I7 | the Owner's own permissions are restored afterwards | 183 vs 183 |
| PASS | I8 | Owner may start master impersonation (sensitive permission) | HTTP 200  |
| PASS | I9 | master mode exposes the target's own permission set (not the Owner's) | 44 vs 183 |
| PASS | I10 | master impersonation is gated by its own permission for non-Owners | forbidden |
| PASS | I11 | a rank without use:impersonation cannot impersonate (no bypass) | HTTP 403 |
| PASS | I12 | impersonation of a higher rank is refused | HTTP 403 |

## cors

| result | id | check | detail |
|---|---|---|---|
| PASS | C1 | preflight for the allowed origin succeeds | HTTP 204 |
| PASS | C2 | preflight echoes the exact origin (not *) | https://staff-portal-dev-v1.vercel.app |
| PASS | C3 | preflight allows credentials | true |
| PASS | C4 | X-Requested-With, X-CSRF-Token and If-Match are allowed request headers | Content-Type, Accept, X-Requested-With, X-CSRF-Token, If-Match, Authorization |
| PASS | C5-GET | preflight for GET is accepted with the right method set | GET,POST,PATCH,PUT,DELETE,OPTIONS |
| PASS | C5-POST | preflight for POST is accepted with the right method set | GET,POST,PATCH,PUT,DELETE,OPTIONS |
| PASS | C5-PUT | preflight for PUT is accepted with the right method set | GET,POST,PATCH,PUT,DELETE,OPTIONS |
| PASS | C5-PATCH | preflight for PATCH is accepted with the right method set | GET,POST,PATCH,PUT,DELETE,OPTIONS |
| PASS | C5-DELETE | preflight for DELETE is accepted with the right method set | GET,POST,PATCH,PUT,DELETE,OPTIONS |
| PASS | C6 | a hostile origin receives no allow-origin header | (absent) |
| FAIL | C7 | a credentialed cross-origin read from a hostile origin is refused | HTTP 200 |
| PASS | C8 | a hostile-origin write is refused before any mutation | HTTP 403 |
| PASS | C9 | same-origin/CLI requests (no Origin header) are still served | HTTP 200 |
| PASS | C10 | error responses carry CORS headers so the browser can read the status | HTTP 403 acao=https://staff-portal-dev-v1.vercel.app |
| PASS | C11 | Vary: Origin is present on origin-sensitive responses | rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Cookie, Origin |
| PASS | C12 | Vary includes Cookie on responses that depend on the session | rsc, next-router-state-tree, next-router-prefetch, next-router-segment-prefetch, Cookie, Origin |
| PASS | C13 | unauthenticated JSON requests are not redirected with credentials | HTTP 200 location=none |
| INFO | C14 | public endpoint behaviour for an unlisted origin | HTTP 403 (no ACAO) |
| PASS | C15 | Origin: null is never honoured for credentialed requests | (absent) |
| PASS | C16 | GET /api/health reports the effective configuration without secrets | auth,cookies,cors,database,deployment,discord,media,ok,service,time,warnings |
| INFO | C16b | health snapshot | {"db":"connected","cors":{"credentials":true,"configuredOrigins":2,"invalidEntries":0,"publicOpen":false},"media":"unconfigured"} |

## cookies

| result | id | check | detail |
|---|---|---|---|
| PASS | K1 | login sets both ph_session and ph_csrf | ph_session,ph_csrf |
| PASS | K2 | ph_session is HttpOnly | {"name":"ph_session","value":"eyJzaWQiOiJzZXNzXzI4NGJhNTc0ZWFkYWQ0NTgxZDFjMTUwZCIsInR2IjoyLCJleHAiOjE3OTA5NTUwOTc3MDN9.9ZXkFSwArJECMzhE5_jrdbXTRLYpIBlyrdrjz_z5Y |
| PASS | K3 | ph_session is Secure (always emitted in production / cross-site mode) | secure=true |
| PASS | K4 | ph_session SameSite=None (COOKIE_SAMESITE=none) | SameSite=None |
| PASS | K5 | ph_session Path=/ | Path=/ |
| PASS | K6 | ph_csrf is NOT HttpOnly (the frontend must read it) | {"name":"ph_csrf","value":"ZRVk-mt5mremN5oMQafay08p_UFzXe0Y","path":"/","max-age":"43200","samesite":"None","secure":true} |
| PASS | K7 | ph_csrf is Secure | secure=true |
| PASS | K8 | ph_csrf SameSite=None | SameSite=None |
| PASS | K9 | ph_csrf Path=/ | Path=/ |
| INFO | K10 | remember=false issues a browser-session cookie (no Max-Age/Expires) | yes |
| PASS | K11 | a cross-origin authenticated request with cookies + CSRF header succeeds | HTTP 200 |
| PASS | K12 | cookie mutation without a CSRF header but with X-Requested-With + allowed origin is accepted (the frontend's cross-site fallback) | HTTP 201  |
| PASS | K13 | a cookie mutation from a hostile origin is refused | HTTP 403 |
| PASS | K14 | a mismatched CSRF token is refused (no fallback) | HTTP 403 forbidden |
| PASS | K15 | cookie mutation with no CSRF header and no X-Requested-With is refused | HTTP 403 |

## metrics

| result | id | check | detail |
|---|---|---|---|
| PASS | M1 | dashboard summary responds with the contract envelope | HTTP 200 |
| PASS | M2 | analytics responds 200 for an Owner | HTTP 200 |
| PASS | M3 | every staff row exposes statistics built from real sources | 10/10 staff rows |
| PASS | M4 | no non-finite numbers in statistics | 0 non-finite |
| PASS | M5 | no out-of-contract availability markers leak into staff statistics | 0 marker(s) |
| INFO | M5b | sample measured statistics | owner: trainingProgress=100 reports=0 mods=1 trend=8 / arena.test.gatethtvd: trainingProgress=100 reports=0 mods=0 trend=8 / arena.test.duplicate: trainingProgr |
| PASS | M6 | training progress is a finite number for every member | 0 bad rows |
| FAIL | M7 | audit is a server-written list (frontend never posts audit) | 0 entries |
| PASS | M8 | audit rows are complete (id + ISO timestamp) |  |
| FAIL | M9 | audit rows carry a real server-side actor identity | 0/0 with actor |
| PASS | M10 | staff activity is populated by the provisioning mutations | 22 rows |
| PASS | M11 | analytics contains no NaN/Infinity |  |

## persistence-and-concurrency

| result | id | check | detail |
|---|---|---|---|
| PASS | P4 | CREATE then READ returns the same record | id=chg_c77626aa9de8b861c3a4dc78 |
| PASS | P5 | UPDATE is confirmed with the updated entity | 200 second value after update |
| PASS | P6 | READ after UPDATE shows the new value | second value after update |
| PASS | P7 | a fresh staff account can be created | HTTP 201 {"staff":"staff_257b24b1130de2e6ff78e386","modId":"PH-0011","tempPassword":"Dup123456789"} |
| PASS | P8 | duplicate usernames are refused (409 conflict) | HTTP 409 conflict |
| PASS | P9 | a second Owner cannot be created through the API | HTTP 403 forbidden |
| PASS | P10 | a stale baseDocumentUpdatedAt is rejected with 409 | HTTP 409 conflict |
| PASS | P11 | the same save with the current timestamp is accepted | HTTP 200  |
| PASS | P12 | a stale If-Match revision is rejected (409) | HTTP 409 conflict |
| PASS | P13 | a matching If-Match revision is applied | HTTP 200 |
| PASS | P14 | the probe override is removed again (clean state) | HTTP 200 |
| PASS | P15 | a permission write without If-Match is refused (428/400) | HTTP 428 precondition_required |
| PASS | P16 | a transactional multi-document write (account + history row) persisted both sides | HTTP 200 history 5 -> 6 |
| INFO | P17 | junior standing after all evaluation fixtures | standing=good evaluations=3 |

