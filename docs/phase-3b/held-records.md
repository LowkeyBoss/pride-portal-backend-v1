# Manual review queue — synthetic fixtures only

The IDs below refer to `scripts/rehearse-temporal.mjs`, not to staff or production documents. **None of the ten can safely be converted automatically.** The migration holds each entire document; the rerun checks each against its source using BSON bytes. Missing provenance is a reason to retain the original, not a license to choose a convenient interpretation.

|Collection / synthetic ID|Field and recorded value|What a reviewer needs before deciding|
|---|---|---|
|staffAccounts / fixture1|birthday `02-29`, no birthYear|Obtain the actual year from an authorized source; a leap year chosen merely to satisfy validation is not evidence.|
|staffAccounts / fixture2|birthday `05-06-2001`|Both May 6 and June 5 are valid. Verify the original entry format or confirm the date.|
|staffAccounts / fixture3|birthday `02-29`, birthYear 1900|1900 was not a leap year. Confirm which component is erroneous; neither dropping the day nor changing the year is safe.|
|staffAccounts / fixture6|birthday `2022-02-29`|The specified date does not exist. Obtain the correct date; do not roll into March.|
|staffAccounts / fixture7|staffSince `2024-01-03`, joinedAt `2024-02-03`|Both dates are valid but disagree. Verify the authoritative join event or whether the fields historically meant different things.|
|evaluations / fixture1|dueAt `01/02/2024`|Slash-delimited month/day order is unknown. Obtain the writer's locale/contract or the intended deadline.|
|calendarEvents / fixture1|allDay startsAt BSON `2024-02-03T00:00:00Z`|It is an instant, not proof of the intended civil day. Recover the originating all-day convention and timezone.|
|staffHistory / fixture0|timeKnown false, occurredAt BSON `2024-02-03T00:00:00Z`, no eventDate|Confirm the original civil day and preserve evidence of the legacy instant. Do not assert midnight was the event time.|
|staffHistory / fixture1|timeKnown true, occurredAt `2024-12-31T23:59:59`|Wall-clock time lacks offset/zone. Identify the source timezone and offset for this event before expressing it as UTC.|
|trainingAssignments / fixture1|dueDate BSON `2024-02-29T17:01:02.003Z`|Determine whether this was an exact deadline or represents a day in an identified zone. Converting it blindly loses information.|
