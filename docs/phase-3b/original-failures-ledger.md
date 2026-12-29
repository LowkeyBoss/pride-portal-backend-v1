# Paired evidence: all 16 original failures

Before: `handoff/phase-3b/baseline/review-evidence.json`. After: `handoff/phase-3b/evidence/backend-suite.json`. Matched by exact file, suite and title, not by aggregate totals. The original and Phase 3A runs both failed these cases. The current backend passed all 16. Frontend observations below are not a claim of a green frontend suite.

## 1. Evaluation write authorization

**Original test:** `src/authorization.integration.test.ts:155` — writes: 403 `forbidden` without the permission, a 4xx validation error (never 403/5xx) with it.

**Before:** 400 bad_request for Moderator and Junior Moderator. Both empty POSTs to /api/evaluations failed on required action. The route dispatches by action before the create:evaluations check. No write succeeded.

**Resolution — Implementation:** Authorize writes before dispatch; an authorized malformed command still returns 400.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “distinguishes unauthorized dispatch from authorized invalid evaluation and internal-record payloads”.

**Frontend:** Evaluation date requests now send a civil day; authorization is a server check.

## 2. Cross-staff profile access

**Original test:** `src/authorization.integration.test.ts:284` — another staff member's profile and effective permissions need the matching permission.

**Before:** 200. The Junior read of a Moderator profile succeeded under the default view:staff grant. The preceding check rejecting staffId on the effective-permissions route passed.

**Resolution — Implementation:** A directory grant alone permits the working roster, not another full profile or permission set.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “separates basic, full, contact, private, notes, and directory scope even after an immediate change”.

**Frontend:** Real and mock staff adapters distinguish the roster from the profile.

## 3. Senior Moderator hierarchy checks

**Original test:** `src/authorization.integration.test.ts:315` — a senior mod cannot file records or evaluations about an admin, the owner, a peer or themselves.

**Before:** 403 / 400 / 403 for records / staff-records / evaluations. On the first Admin target, the internal record type note failed input validation before the target-rank check. The fixture also omits occurredAt. The rest of the target loop was not established.

**Resolution — Implementation and fixture:** Reject protected targets before validating record details; accept lower targets with an enumerated record type and explicit occurrence time.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “distinguishes unauthorized dispatch from authorized invalid evaluation and internal-record payloads”.

**Frontend:** Follow-up day and occurrence instant have separate editor conversions.

## 4. Termination and session invalidation

**Original test:** `src/authorization.integration.test.ts:500` — terminating an account revokes its live sessions at once and blocks login.

**Before:** 403 forbidden. The Admin removal request lacked manage:staff_termination. The assertions about post-termination sessions and login were not reached.

**Resolution — Implementation and changed policy:** Deny Admins by default; verify lower-only termination after an Owner grant, immediate session invalidation and blocked login.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “discards legacy grants, applies exceptions, all-Admins resets and next-request revocation with live sessions”.

**Frontend:** Production manager handles rank and individual assignments; remove/terminate actions use the independent right.

## 5. Evaluation completion and notification sequence

**Original test:** `src/data.integration.test.ts:186` — commendations, warnings, evaluations, training and rank/standing changes each notify the person concerned.

**Before:** 200. The helper defaults to 201. Assignment returned 201, but updating an evaluation with action complete returns 200. This failure is not evidence that notification delivery failed.

**Resolution — Test contract; notification coverage strengthened:** Assignment creates (201); completion updates (200). Assert both notifications independently of the status code.

**After: PASS.** Same named case retained in the full suite. The corrected original case itself is the regression test; no separate new case claimed.

**Frontend:** No notification UI change was required for the HTTP status correction.

## 6. Evaluation audit retrieval and attribution

**Original test:** `src/evaluation-training.integration.test.ts:297` — every mutation writes an audit record with the server-derived actor.

**Before:** 200; entries undefined; TypeError on filter. GET /api/audit returns items. The test reads entries and stops before checking actions or attribution.

**Resolution — Test and client contract:** Read audit items with nextCursor, derive actor and timestamp from server, restrict private fields and do not lose events at tied timestamps.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “paginates the entire audit including tied timestamps, in order, without leaking metadata to ordinary readers”.

**Frontend:** External audit adapter reads items and follows cursors; server, not client, records events.

## 7. Training module ordering

**Original test:** `src/evaluation-training.integration.test.ts:440` — status changes and both ordering endpoints return the contract envelopes.

**Before:** [module2Id, draftModuleId, moduleId]. Only the two submitted IDs are renumbered. The omitted draft keeps order 0 and sorts ahead of the item now at order 1.

**Resolution — Implementation:** Order explicit IDs first, preserving prior sibling order for omitted modules, including drafts; new modules append.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “supports independent track/module patches, ordered omissions, later additions and reload”.

**Frontend:** Server order is authoritative; no UI reorder proof in the five-rank harness.

## 8. Applications opening and submission

**Original test:** `src/integration.test.ts:444` — publishes open applications and accepts submissions.

**Before:** 400 bad_request. The test sends settings via POST. POST accepts create-form or duplicate-form; the settings and missing-active-form precondition are handled by PATCH. Submission is not reached.

**Resolution — Test contract and workflow guards:** POST creates or duplicates; PATCH operates on settings or form lifecycle. Opening without an active published form returns 428.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “creates, duplicates, publishes and reviews the saved snapshot, not a later version, without source or IP metadata”.

**Frontend:** Existing manager adapter uses action-specific verbs; date answers now use canonical calendar values.

## 9. Staff statistics field list

**Original test:** `src/metrics.integration.test.ts:56` — a fresh member has finite measured zeros and NO availability markers.

**Before:** The same 10 keys in alphabetical order. Only the received keys were sorted. The equality assertion fails before the zero-value and availability checks.

**Resolution — Test contract; schema extended:** Compare both key sets without declaration-order assumptions. Preserve finite measured zeros and distinguish submitted vs handled tickets.

**After: PASS.** Same named case retained in the full suite. The corrected original case itself is the regression test; no separate new case claimed.

**Frontend:** No dashboard summary mapping was added.

## 10. Ticket attribution and response-time statistics

**Original test:** `src/metrics.integration.test.ts:135` — issued warnings feed actionMix and moderations; resolved requests feed tickets and response time.

**Before:** ticketsHandled = 0. The test reads the requester after an Admin resolved the request. The DTO attributes tickets by resolvedBy, not by requester. The later response-time checks are not reached.

**Resolution — Implementation and test contract:** Resolver receives handling and response latency; requester gets submitted credit; warnings are attributed to issuing staff.

**After: PASS.** Same named case retained in the full suite. The corrected original case itself is the regression test; no separate new case claimed.

**Frontend:** Backend metrics feed existing statistics; no invented online or quarterly measures.

## 11. Calendar archive

**Original test:** `src/resources.integration.test.ts:113` — create with validation, edit by creator or manager only, archive by delete:calendar.

**Before:** 403. The Moderator created the event, but PATCH archive requires manage:calendar. This is not the DELETE operation.

**Resolution — Implementation:** Creator may edit and archive own event, not restore it. Managing another event requires corresponding permission.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “sorts timeless days across a year boundary, normalizes timed events and never shifts all-day values”.

**Frontend:** Reader and manager distinguish all-day from timed event values.

## 12. Training catalog editing

**Original test:** `src/resources.integration.test.ts:171` — catalog -> assignment -> own progress, with rights, views and 404s.

**Before:** 400; module undefined. A title-only PATCH lacks the required status. Content editing uses POST with an id; PATCH handles status and ordering.

**Resolution — Implementation:** Each supported PATCH field works independently. Title-only updates must preserve status and all other omitted fields.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “supports independent track/module patches, ordered omissions, later additions and reload”.

**Frontend:** Server response is authoritative. Builder controls not exercised in the five-rank browser run.

## 13. Self-service staff profile editing

**Original test:** `src/resources.integration.test.ts:314` — self-service edits are validated and persisted; editing others follows the rank hierarchy.

**Before:** PATCH 200 and GET 200; birthday and email empty, avatarUrl null. The route handles birthdayVisible and avatar, not the submitted birthday, email or avatarUrl keys. Later cross-rank edit assertions are not reached.

**Resolution — Implementation and fixture:** Validate and persist own or authorized lower-rank edits; drop administrative keys from profile edits. Verify persistence on new sign-in.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “validates lower edits, persists through reauthentication and clears optional fields without inventing contacts”.

**Frontend:** Account settings edit email and full birthday; browser exercised email edit and birthday read.

## 14. Directory contact projection

**Original test:** `src/resources.integration.test.ts:372` — the directory never leaks secrets, and contact details are gated by permission.

**Before:** Nonempty check false. The synthetic Owner has email null. A contact grant does not populate a missing value. The preceding checks against credential material passed.

**Resolution — Implementation and fixture:** No synthetic contact fallback. A missing contact stays missing; gate actual private/contact fields before serialization.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “limits nested identities, search, direct access, private history, and applications before serialization”.

**Frontend:** Directory tolerates partial rows, and restricted profiles do not fabricate statistics.

## 15. Changelog deletion authorization

**Original test:** `src/resources.integration.test.ts:692` — changelogs: structured entries persist, order is newest-first, rights enforced.

**Before:** 200 for Admin. DELETE archives using manage:changelog, which Admin has. The test expects a distinct Owner-only delete rule.

**Resolution — Implementation:** Only Owner may archive or delete, including PATCH; Owner deletion preserves an audited tombstone. Creation/editing are separate rights.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “protects changelog archive, unpublish, deleted and alternate edits and retains the evidence”.

**Frontend:** Archive/delete UI and mock checks separated from ordinary editing. Browser exercised Owner mutations and non-Owner direct rejection.

## 16. Application review and IP-visibility flow

**Original test:** `src/resources.integration.test.ts:781` — a public submission is stored with an immutable snapshot, reviewed by an admin, and IPs stay hidden without permission.

**Before:** 400 bad_request. The setup sends settings via POST instead of PATCH. It stops before creating, reviewing or checking the submission and IP visibility.

**Resolution — Test contract and privacy implementation:** Submit against published active form; freeze questions and answers for review, filter source/IP metadata, audit review status changes.

**After: PASS.** Same named case retained in the full suite. Additional passing regression in `src/phase-3b.integration.test.ts`: “creates, duplicates, publishes and reviews the saved snapshot, not a later version, without source or IP metadata”.

**Frontend:** Date answer renderer changed. Complete frontend application test suite is not green.
