# Dashboard summary: why the adapter remains unavailable

`GET /api/dashboard/summary` derives identity from the session, not a caller-supplied `userId`. It requires `view:dashboard` and returns `{ generatedAt, panels: { staff, evaluations, training, calendar, announcements, activity } }`. Each panel is `{ name, ok, data }`. Exceptions return `ok:false,data:null`; permission-limited panels can be successful but empty, null or missing private fields. A 200 is not six successful panels. Direct Mongo tests exercise access, birthday visibility and the absence of applicant payloads independently of the page.

The frontend calls `dashboardService.getSummary(user.id)` and expects **one complete flat `DashboardSummary`**. There is no representation for a forbidden, failed, or unavailable individual metric. The external service remains unavailable; the mock also reports the limitation instead of substituting demo numbers. None of the following are estimated:

| Frontend requirement | Actual backend data and unresolved mapping |
|---|---|
| `staffTotal` | `staff.data.total` counts non-archived accounts. Directly usable if that definition is accepted and the panel succeeded. |
| `staffOnline` | `active` is an account status; `byRank` and gated `byStanding` are distributions. None measures online presence. The page also contains a hard-coded “+2 today” delta; no trend series is returned. Do not enable it as a live statistic. |
| `evaluationsPending` | Counts are `total`, `scheduled`, `completed`, scoped to self or all. No contract says every non-completed evaluation, or exactly every scheduled evaluation, is pending. |
| `evaluationsCompletedThisQuarter` | The completed count spans all time. Define quarter boundaries, timezone and audience; compute from actual completion events. |
| `trainingProgress` | The panel counts recorded progress on published modules/tracks and supplies `percent`, `required`, `requiredCompleted`, `progressRecords`. Missing progress rows are not the denominator. No rows gives 100. For elevated readers this can aggregate other members. Not proof the current user's assigned modules are all complete. |
| `upcomingBirthdays` | Authorized birthdays in the next 30 days; at most ten returned. List length is not a total and inaccessible fields are not zero. |
| `nextBirthday` | The capped list is not ordered by the next birthday occurrence and contains projected staff, not a full `StaffMember`. Define nearest occurrence, ties and leap days; return a small authorized birthday DTO rather than widening profile access. |
| `activity` | Up to ten scoped staff activity records. The UI needs `ActivityItem.type`; storage supplies `kind`. Map supported kinds, validate links, preserve the viewer's scope and handle an unavailable panel. |
| `announcements` | Five published records with `body`, `createdBy`, `pinned` etc. The card expects `content`, `authorId`, `priority`, and `readBy` (used to determine whether this user read it). No priority/read-receipt projection here. Do not invent priority, an author, or an unread state. |
| `upcoming` | Up to five future events already projected by `calendarEventDto`. Validate the UI event type, null end/location, civil all-day versus timed event and empty versus restricted state. This does not solve the missing scalar metrics. |

**Decision:** no safe adapter implements the current required return type from this response. A narrower panel-aware page could render the verified subset, but that is a UI/contract change, not a field rename. Before changing it, approve which metrics to omit or compute, presence and reporting-period definitions, and privacy-safe projections. Then test empty, denied, failed and successful panels separately. No dashboard/statistics implementation or production query was added in this phase.
