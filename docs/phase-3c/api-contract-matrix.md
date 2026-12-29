# Production adapter inventory — local Phase 3C

A registry entry proves adapter selection, not a successful workflow. The real-browser suite checks the paths below; results and any interrupted checks are recorded separately in the handoff. A dashboard shell is not proof of a working summary adapter.

| UI feature | API / boundary | Verification scope |
|---|---|---|
| Login, session, password replacement, logout | `/api/auth/{login,session,password,logout}` | Independent rank logins, mandatory rotation, refresh, old password rejection, Secure HttpOnly cookie |
| Management, directory, profile, settings | `/api/staff`, `/api/staff/:id`, `/api/settings` | Four synthetic creations, profile and settings persistence, Junior private-read denial, formatted dates |
| Permissions and audit | `/api/permissions`, `/effective`, `/api/audit` | Owner-only governance; Admin and Senior existing-session changes, protected Owner target, audit view |
| Application review and history | `/api/applications/submissions`, `/api/staff/:id/applications` | Direct permission outcomes; review is not history access. Not full end-to-end application-manager acceptance |
| Calendar and changelog | `/api/calendar-events`, `/api/changelogs` | Leap-day create/read; Owner archive/delete; others forbidden |
| Dashboard summary | `/api/dashboard/summary` | Connected and browser-verified: the directory total is read only from a successful staff panel. It includes inactive, non-archived accounts; it is not presence. The legacy flat adapter stays unavailable. Unsupported metrics are omitted, and failed panels are not zero |
| Announcements, analytics, moderation, requests, suggestions, search, teams, general uploads | Explicit unavailable services | No production mock substitution; these have no accepted frontend adapter |
| Training, evaluations, mentorship, performance/standing records, staff records/history management | Candidate API adapters | Not signed off: individual authenticated UI read/write/error contracts not exercised across roles here |
| Notifications, birthdays, handbook, resources, document administration, backgrounds, login history, sessions management | Candidate adapters/composite views | Not signed off: per-view pagination, scoped empties, denial, persistence or media dependency needs specific acceptance. No external media or OAuth tests |

The backend remains authoritative even when a control is hidden. Unsupported views must distinguish lack of permission, unavailable data, and a genuinely empty result; a mocked response cannot clear this matrix.
