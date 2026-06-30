# BLS Load & Performance Tests (k6)

[k6](https://k6.io) load-test scripts exercising the hot paths of the BLS API
(task 30.5, Req 22.1, 22.2). They drive realistic traffic against a running API
so the token-bucket rate limiting, RLS-per-request transaction pattern, and the
offline-sync endpoint can be profiled under load.

## Scripts

| Script | Path exercised | Notes |
| --- | --- | --- |
| `auth.js` | `POST /auth/otp/request` + `/auth/otp/verify` (and Admin `/auth/login`) | Worker OTP + Admin login; expect some `429` under burst (per-IP throttle / rate limit) |
| `count-submission.js` | `POST /lots/stage1` | Stage 1 pickup count creation with an `Idempotency-Key` |
| `sync.js` | `POST /sync` | Offline batch sync: first-apply, idempotent replay, and version-conflict mix |

## Running

```bash
# Install k6: https://grafana.com/docs/k6/latest/set-up/install-k6/
export BLS_BASE_URL=http://localhost:3000/api/v1
export BLS_ACCESS_TOKEN=<a valid worker access token>   # for count/sync scripts

k6 run perf/auth.js
k6 run perf/count-submission.js
k6 run perf/sync.js
```

Each script defines staged ramp-up/steady/ramp-down stages and `thresholds`
(p95 latency + error rate) so a run fails CI if latency or error budgets are
exceeded. Tune `vus`/`duration` via env vars (`K6_VUS`, `K6_DURATION`) or edit
the `options.stages`.

> These scripts are intended for a dedicated load-test environment, never
> production. Point `BLS_BASE_URL` at a staging deployment.
