# Local regression suite (disposable runner MongoDB)

- lint: success
- typecheck: success
- build: success
- vitest: success

```json
{
  "testFiles": 140,
  "passed": 289,
  "failed": 19,
  "pending": 0,
  "skipped": 0
}
```

## Failures (19)

### authorization.integration.test.ts — writes: 403 `forbidden` without the permission, a 4xx validation error (never 403/5xx) with it

```
AssertionError: mod POST /api/evaluations (create:evaluations) should be denied: HTTP 400 {"error":"`action` is required.","code":"bad_request"}
junior POST /api/evaluations (create:evaluations) should be denied: HTTP 400 {"error":"`action` is required.","code":"bad_request"}: expected [ …(2) ] to deeply equal []
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/authorization.integration.test.ts:176:43
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### authorization.integration.test.ts — another staff member's profile and effective permissions need the matching permission

```
AssertionError: expected 200 to be 403 // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/authorization.integration.test.ts:304:25
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### authorization.integration.test.ts — a senior mod cannot file records or evaluations about an admin, the owner, a peer or themselves

```
AssertionError: HTTP 400 {"error":"`type` must be one of: verbal_warning, formal_warning, written_warning, final_warning, other_warning, task_assigned, task_completed, missed_task, overdue_task, performance_concern, performance_improvement, conduct_concern, policy_concern, attendance_concern, activity_concern, probation, suspension, demotion_restriction, administrative_action, recognition, other_record.","code":"bad_reque: expected 400 to be 403 // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/authorization.integration.test.ts:334:45
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### authorization.integration.test.ts — terminating an account revokes its live sessions at once and blocks login

```
AssertionError: HTTP 403 {"error":"Missing required permission: manage:staff_termination.","code":"forbidden"}: expected 403 to be 200 // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/authorization.integration.test.ts:514:53
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### data.integration.test.ts — commendations, warnings, evaluations, training and rank/standing changes each notify the person concerned

```
AssertionError: {"evaluation":{"id":"eval_c6f15be8255a87b50ee092ca","staffId":"staff_29782c4be95ab4397ce29f91","evaluatorId":"staff_6bf3cb18c37254428a0c9a55","evaluationDate":"2026-10-02T14:23:29.846Z","period":"Q1 2027","status":"completed","scores":{"moderation":7,"communication":8,"teamwork":8,"activity":7,"judg: expected 200 to be 201 // Object.is equality
    at ok (/home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/data.integration.test.ts:200:46)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/data.integration.test.ts:213:5
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### data.integration.test.ts — 409: duplicate unique values are conflicts, and a repeated vote is refused

```
AssertionError: HTTP 400 {"error":"`staffSince` must use MM-DD-YYYY format.","code":"bad_request"}: expected 400 to be 201 // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/data.integration.test.ts:475:49
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### evaluation-training.integration.test.ts — every mutation writes an audit record with the server-derived actor

```
TypeError: Cannot read properties of undefined (reading 'filter')
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/evaluation-training.integration.test.ts:315:26
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### evaluation-training.integration.test.ts — status changes and both ordering endpoints return the contract envelopes

```
AssertionError: expected [ Array(3) ] to deeply equal [ Array(3) ]
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/evaluation-training.integration.test.ts:460:62
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### integration.test.ts — rejects bad passwords, unknown users, and inactive accounts

```
AssertionError: expected 401 to be 423 // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/integration.test.ts:72:30
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### integration.test.ts — enforces rank ceilings and owner-only permissions

```
AssertionError: {"error":"`staffSince` must use MM-DD-YYYY format.","code":"bad_request"}: expected 400 to be 201 // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/integration.test.ts:191:56
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### integration.test.ts — publishes open applications and accepts submissions

```
AssertionError: {"error":"`action` must be create-form or duplicate-form.","code":"bad_request"}: expected 400 to be 428 // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/integration.test.ts:459:58
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### metrics.integration.test.ts — a fresh member has finite measured zeros and NO availability markers

```
AssertionError: expected [ 'actionMix', 'activityScore', …(8) ] to deeply equal [ 'reportsHandled', …(9) ]
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/metrics.integration.test.ts:60:57
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### metrics.integration.test.ts — issued warnings feed actionMix and moderations; resolved requests feed tickets and response time

```
AssertionError: expected +0 to be 1 // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/metrics.integration.test.ts:167:40
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### resources.integration.test.ts — create with validation, edit by creator or manager only, archive by delete:calendar

```
AssertionError: expected 403 to be 200 // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/resources.integration.test.ts:157:121
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### resources.integration.test.ts — catalog -> assignment -> own progress, with rights, views and 404s

```
AssertionError: expected undefined to match object { title: 'Renamed' }
    at Proxy.<anonymous> (file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/expect/dist/index.js:1155:10)
    at Proxy.<anonymous> (file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/expect/dist/index.js:1029:14)
    at Proxy.methodWrapper (file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/chai/index.js:1686:25)
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/resources.integration.test.ts:274:42
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### resources.integration.test.ts — self-service edits are validated and persisted; editing others follows the rank hierarchy

```
AssertionError: expected { …(39) } to match object { bio: 'Hello there', …(5) }
(48 matching properties omitted from actual)
    at Proxy.<anonymous> (file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/expect/dist/index.js:1155:10)
    at Proxy.<anonymous> (file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/expect/dist/index.js:1029:14)
    at Proxy.methodWrapper (file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/chai/index.js:1686:25)
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/resources.integration.test.ts:329:30
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### resources.integration.test.ts — the directory never leaks secrets, and contact details are gated by permission

```
AssertionError: expected false to be true // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/resources.integration.test.ts:388:56
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### resources.integration.test.ts — changelogs: structured entries persist, order is newest-first, rights enforced

```
AssertionError: expected 200 to be 403 // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/resources.integration.test.ts:746:94
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

### resources.integration.test.ts — a public submission is stored with an immutable snapshot, reviewed by an admin, and IPs stay hidden without permission

```
AssertionError: HTTP 400 {"error":"`action` must be create-form or duplicate-form.","code":"bad_request"}: expected 400 to be 428 // Object.is equality
    at /home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/src/resources.integration.test.ts:789:55
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at file:///home/runner/work/pride-portal-backend-v1/pride-portal-backend-v1/node_modules/@vitest/runner/dist/chunk-hooks.js:752:20
```

