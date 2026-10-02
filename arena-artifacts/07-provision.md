# Synthetic Staff Portal data set

Backend: `http://127.0.0.1:3000` · origin `https://staff-portal-dev-v1.vercel.app` · 2026-10-02T14:29:04.999Z

| step | status |
|---|---|
| owner-login | ok |
| staff-accounts | ok |
| staff-sessions | ok |
| staff-profiles | ok |
| staff-status-and-standing | ok |
| records-and-history | ok |
| evaluations | ok |
| training-catalog | fail — POST /api/training/catalog -> HTTP 409 {"error":"That value is already in use.","code":"conflict"} |
| training-assignments-and-progress | fail — POST /api/training -> HTTP 404 {"error":"Training module not found.","code":"not_found"} |
| documents | ok |
| calendar | ok |
| changelogs-and-announcements | ok |
| applications | ok |
| permission-overrides | ok |
| audit-and-notification-sources | ok |
| contract-envelopes | ok |

## Created / verified

- `staff`: 6
- `sessions`: 6
- `profileUpdates`: 4
- `statusChanges`: 2
- `standingChanges`: 1
- `records`: 1
- `staffRecords`: 1
- `history`: 1
- `commendations`: 1
- `evaluationSchedules`: 1
- `evaluations`: 3
- `evaluationsCompleted`: 2
- `evaluationsAcknowledged`: 1
- `trainingTracks`: 1
- `trainingModules`: 1
- `trainingAssignments`: 3
- `documents`: 2
- `documentsPublished`: 1
- `documentRevisions`: 1
- `bookmarks`: 1
- `collaborators`: 1
- `documentOrder`: 1
- `calendarEvents`: 4
- `changelogs`: 3
- `announcements`: 1
- `applicationForms`: 2
- `applicationFormsPublished`: 1
- `applicationFormsArchived`: 1
- `applicationSettings`: 1
- `applicationSubmissions`: 3
- `applicationStatusChanges`: 3
- `applicationPrivacy`: 1
- `permissionOverrides`: 2

## Contract envelopes

- OK `/api/staff` — GET /staff -> {staff:[…]} (HTTP 200)
- OK `/api/evaluations` — GET /evaluations -> {evaluations:[…]} (HTTP 200)
- OK `/api/training` — GET /training -> {progress:[…]} (HTTP 200)
- OK `/api/training/catalog?view=member` — GET /training/catalog?view=member -> {tracks:[…with modules…]} (HTTP 200)
- OK `/api/training/assignments` — GET /training/assignments -> {assignments:[…]} (HTTP 200)
- OK `/api/documents?type=handbook` — GET /documents -> {documents:[…]} (HTTP 200)
- OK `/api/calendar-events` — GET /calendar-events -> {events:[…]} (HTTP 200)
- OK `/api/notifications` — GET /notifications -> {notifications:[…]} (HTTP 200)
- OK `/api/changelogs` — GET /changelogs -> {entries:[…]} (HTTP 200)
- OK `/api/staff-records` — GET /staff-records -> {records:[…]} (HTTP 200)
- OK `/api/records` — GET /records -> {records:[…]} (HTTP 200)
- OK `/api/staff/history` — GET /staff/history -> {history:[…]} (HTTP 200)
- OK `/api/applications` — GET /applications -> manager snapshot {settings,forms,statusHistory} (HTTP 200)
- OK `/api/applications/submissions` — GET /applications/submissions -> {submissions:[…]} (HTTP 200)
- OK `/api/permissions` — GET /permissions -> {overrides,revision} (HTTP 200)
- OK `/api/settings` — GET /settings -> flat settings object (HTTP 200)
- OK `/api/public/applications` — GET /public/applications -> {open,closedMessage,opensAt,form} (HTTP 200)

## Failures

- training-catalog: POST /api/training/catalog -> HTTP 409 {"error":"That value is already in use.","code":"conflict"}
- training-assignments-and-progress: POST /api/training -> HTTP 404 {"error":"Training module not found.","code":"not_found"}
- audit-and-notification-sources: no audit entries were produced by the mutations above
