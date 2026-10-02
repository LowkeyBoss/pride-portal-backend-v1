# Index verification against the real database

- collections expected by the application index catalog: 35
- collections present after initialization: 37
- not created (no index declared for them): []
- live indexes: 91
- catalog entries verified in MongoDB: 52/52
- missing: []
- mismatched: []
- extra on server: ["trainingAssignments.assignment_uq {moduleId:1,staffId:1}","trainingModules.slug_uq {slug:1}"]

```json
{
  "catalogSource": "src/db/mongo.ts (parsed)",
  "expected": 52,
  "verified": 52,
  "missing": [],
  "mismatched": [],
  "extraOnServer": [
    "trainingAssignments.assignment_uq {moduleId:1,staffId:1}",
    "trainingModules.slug_uq {slug:1}"
  ]
}
```