# Stagecraft Load Testing (`k6`)

This folder contains the **M6.4B** load test script and read-only SQL invariant verification queries for **local development/test environments only**.

> **Important:** Never run `k6-seat-rush.js` against production. No benchmark numbers are claimed in this repository until you execute the script and record your measured output.

## Files

- `k6-seat-rush.js` — 90-second, 20–50 VU mixed workload:
  - `0–15s`: ramp `0 → 20` VUs
  - `15–60s`: ramp `20 → 50` VUs
  - `60–75s`: peak `50` VUs seat contention
  - `75–90s`: ramp down `50 → 0` VUs
  - Traffic split (when `SHOWTIME_ID`, `SEAT_ID`, and `AUTH_TOKEN` are provided): **70%** `GET /api/events`, **20%** `GET /api/shows/:showId/seats`, **10%** `POST /api/shows/:showId/holds`.
  - Separates expected **`409`** contention and **`429`** rate-limit responses from genuine **`5xx`** / unexpected failures.
- `verify-invariants.sql` — read-only PostgreSQL checks confirming zero double-bookings, valid seat ownership, no stale active holds, no duplicate active payment attempts, and seat state consistency.

## Prerequisites

1. Start local infrastructure and API:
   ```powershell
   docker compose up -d postgres redis
   npm run dev:api
   ```
2. (Optional, for the full contention mix) Create a dedicated **test** event/showtime and obtain a customer Bearer JWT (`AUTH_TOKEN`), `SHOWTIME_ID`, and target `SEAT_ID`.

## Running with Docker (no local k6 install required)

```powershell
Get-Content load-tests/k6-seat-rush.js -Raw | docker run --rm -i `
  -e BASE_URL=http://host.docker.internal:4000 `
  -e SHOWTIME_ID=<showtime-uuid> `
  -e SEAT_ID=<seat-uuid> `
  -e AUTH_TOKEN=<customer-jwt> `
  grafana/k6 run -
```

## Running with local Windows `k6`

Install once via Winget or Chocolatey:

```powershell
winget install GrafanaLabs.k6
```

Run:

```powershell
$env:BASE_URL = "http://127.0.0.1:4000"
$env:SHOWTIME_ID = "<showtime-uuid>"
$env:SEAT_ID = "<seat-uuid>"
$env:AUTH_TOKEN = "<customer-jwt>"
k6 run load-tests/k6-seat-rush.js
```

## Post-Test Database Invariant Verification

Run all 5 read-only queries against your local PostgreSQL database and verify **every query returns 0 rows**:

```powershell
Get-Content load-tests/verify-invariants.sql -Raw | docker exec -i stagecraft-postgres psql -U stagecraft -d stagecraft
```

## Interpreting Metrics

- `hold_created_201`: Winning seat holds.
- `hold_conflict_409`: Expected contention rejections (`SEATS_UNAVAILABLE`).
- `hold_rate_limited_429`: Expected Redis/memory rate-limit responses from a single-IP load run (`RATE_LIMIT_HOLD_IP_MAX=30/min` default). Production protections are intentionally left enabled.
- `http_5xx_errors`: Must be `0`.
- `endpoint_*_duration`: Measured `p(50)`, `p(95)`, and `p(99)` latency per endpoint.
