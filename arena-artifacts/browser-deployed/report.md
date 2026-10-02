# Real-browser test of the deployed frontend

Frontend `https://staff-portal-dev-v1.vercel.app` · backend `https://pride-portal-backend-v1-eta.vercel.app` · 2026-10-02T14:32:46.438Z
**3 PASS · 2 FAIL · 1 BLOCKED**

| result | id | check | detail |
|---|---|---|---|
| PASS | B1 | a Chromium binary can be launched | 153.0.8010.12 |
| PASS | B2 | the deployed frontend responds | HTTP 200 from https://staff-portal-dev-v1.vercel.app |
| FAIL | B3 | the frontend build has NEXT_PUBLIC_API_URL configured | Pride Haven STAFF PORTAL Internal staff platform Welcome back. Your team is waiting. The official headquarters for the Pride Haven staff team. Handbook, training, evaluations, calendar and everything |
| FAIL | B4 | a login form is rendered | username inputs=0 |
| BLOCKED | B5 | browser login | no login form on the deployed frontend |
| PASS | B15 | a cross-site page cannot read the backend session (browser-enforced) | {"error":"Failed to fetch"} |
