# Backend HTTP verification — stage `post`

Backend `http://127.0.0.1:3000` · origin `https://staff-portal-dev-v1.vercel.app` · 2026-10-02T14:32:10.258Z

**5 PASS · 0 FAIL · 0 BLOCKED**



## authentication

| result | id | check | detail |
|---|---|---|---|
| PASS | A0 | every synthetic account can sign in (cookie + CSRF issued) | owner,admin,senior,mod,junior |









## persistence-after-restart

| result | id | check | detail |
|---|---|---|---|
| PASS | P0 | the pre-restart marker is still present after a backend restart | marker=chg_c77626aa9de8b861c3a4dc78 rows=7 |
| PASS | P1 | the marker kept its post-update value | second value after update |
| PASS | P2 | indexes survived the restart (a protected read still works) |  |
| PASS | P3 | a duplicate username is still refused after the restart | HTTP 409 conflict |
