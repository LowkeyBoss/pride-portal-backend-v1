# Final database state

- database: pridehaven
- collections: 37
- documents: 468
- indexes: 91
- catalog verified in MongoDB: 52/52
- synthetic accounts by rank: {"owner":1,"junior_mod":7,"admin":1,"moderator":1,"senior_mod":1}

```json
{
  "documentCounts": {
    "announcementReads": 0,
    "announcements": 1,
    "applicationManagerSettings": 1,
    "applicationSubmissions": 3,
    "applications": 3,
    "auditLogs": 162,
    "backgrounds": 0,
    "calendarEvents": 4,
    "changelogs": 7,
    "commendations": 1,
    "documentBookmarks": 1,
    "documentCollaborators": 1,
    "documentRevisions": 2,
    "documents": 2,
    "evaluationSchedules": 1,
    "evaluations": 3,
    "loginEvents": 123,
    "notifications": 12,
    "permissionOverrides": 3,
    "permissionRevisions": 1,
    "profileLinks": 0,
    "rateLimitHits": 30,
    "requests": 0,
    "staffAccounts": 11,
    "staffActivity": 24,
    "staffHistory": 17,
    "staffRecords": 4,
    "staffSessions": 43,
    "suggestionVotes": 0,
    "suggestions": 0,
    "teamBulletins": 0,
    "teamMembers": 0,
    "teams": 0,
    "trainingAssignments": 3,
    "trainingModules": 1,
    "trainingProgress": 3,
    "trainingTracks": 1
  },
  "owner": [
    {
      "username": "owner",
      "staffCode": "PH-0001",
      "rank": "owner",
      "status": "active",
      "archivedAt": "active-slot",
      "tokenVersion": 6,
      "mustChangePassword": false,
      "hashPresent": true,
      "hashIsScryptEnvelope": true,
      "hashLength": 168,
      "plaintextFieldPresent": false
    }
  ],
  "indexVerification": {
    "expected": 52,
    "verified": 52,
    "missing": [],
    "mismatched": [],
    "extraOnServer": [
      "trainingAssignments.assignment_uq {moduleId:1,staffId:1}",
      "trainingModules.slug_uq {slug:1}"
    ]
  }
}
```