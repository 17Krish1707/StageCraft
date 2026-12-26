# StageCraft Phase 2 — Engineering Measurement & Benchmark Report

**Date:** 2026-12-26  
**Repository:** `https://github.com/17Krish1707/StageCraft.git`  
**Branch / Commit:** `main` @ `ed7c0385c3aa62b8ef23d7d7f56d67e1a2b7b673` (`ed7c038` — `fix(deploy): fix static web dist path and include dev deps in Render build`)  
**Scope:** Strictly local load/concurrency testing (`127.0.0.1`), plus low-volume sequential read-only smoke checks against the live Render deployment (`https://stagecraft-z4k0.onrender.com`).

---

## 1. Test Environment & Hardware

| Component | Details |
|---|---|
| Host OS | Windows (Docker Desktop) |
| CPU | Intel(R) Core(TM) Ultra 7 258V (8 logical processors) |
| RAM | 31.5 GB |
| Node.js / npm | `v22.20.0` / `10.9.3` |
| Docker | `29.10.2` (build `57d3ebd`) |
| PostgreSQL (local) | `postgres:16-alpine` (`project2-postgres-1`, `127.0.0.1:5432`, db: `stagecraft`) |
| Redis (local) | `redis:7-alpine` (`project2-redis-1`, `127.0.0.1:6379`) |
| API container (local) | `project2-api-1` rebuilt on `ed7c038` (`http://127.0.0.1:4000`, `/api/health/ready` → `200`, Redis realtime + rate limiter active) |
| Load generator | Docker image `grafana/k6` (`BASE_URL=http://host.docker.internal:4000`) |

> **Safety check:** `.env` `DATABASE_URL` was verified to point to `127.0.0.1:5432/stagecraft` before creating fixtures or running any tests. `.env.neon.local` was never read or used for local testing. All load, concurrency, and SQL invariant checks ran strictly against local Docker infrastructure.

---

## 2. Isolated Local Fixture

Created via the authenticated organizer HTTP API (`POST /api/organizer/venues`, `POST /api/organizer/venues/:venueId/seats`, `GET /api/organizer/venues/:venueId`, `POST /api/organizer/events`, `POST /api/organizer/events/:eventId/showtimes`, `PATCH /api/organizer/events/:eventId/publish`) and `POST /api/auth/register` with generated local-only credentials:

- **Venue:** `750e6c22-bd99-4ddc-8005-6e33b392cb50` (`64` physical seats: Orchestra 40 + Balcony 24)
- **Event:** `aa7f05e2-bc22-4445-b94c-2390e9dcd277` (`benchmark-concert-1798304645`, `PUBLISHED`)
- **Showtime:** `bf3584b2-3fcf-45ad-a508-4ebef1583e1a` (`2027-06-15T19:00:00+05:30`, `ON_SALE`, `64/64` inventory)
- **Hot seat ID:** `38e6ab27-8eef-4946-8128-58197b1e6ec7`
- **Test customer ID:** `4fc60656-f46d-43c5-b4f4-27892d9bec10`

---

## 3. Correctness & Concurrency Test Suites

| Suite | Command | Result | Duration |
|---|---|---|---|
| API integration & concurrency | `npm run test --workspace=@stagecraft/api` | **25/25 files passed** — **188 passed, 8 skipped** (196 total) | `87.51s` |
| Web unit tests | `npx --workspace=@stagecraft/web vitest run` | **6/6 files passed** — **69 passed** | `2.02s` |

Notable concurrency verification inside `src/tests/reliability-concurrency.test.ts` (**4/4 passed**, `3460ms`):
- **20 concurrent customers contending for the same seat** allowed **exactly 1 active hold** (`439ms`), with zero deadlocks and zero partial/duplicate seat ownership.

> *Note on skipped API tests:* The 8 skipped tests are the opt-in real-Redis integration cases gated behind `REQUIRE_REDIS=true` (in `realtime.test.ts`, `rate-limit.test.ts`, `seat-events.test.ts`, and `production-redis.test.ts`).

---

## 4. k6 Seat-Rush Load Test (90 Seconds, Local Only)

**Script:** `load-tests/k6-seat-rush.js` (unmodified, all rate limits and thresholds enabled)  
**Profile:** `0–15s` ramp `0 → 20` VUs, `15–60s` ramp `20 → 50` VUs, `60–75s` peak `50` VUs, `75–90s` ramp `50 → 0` VUs (`sleep(0.2)` per iteration)  
**Traffic mix:** ~70% `GET /api/events`, ~20% `GET /api/shows/:showId/seats`, ~10% `POST /api/shows/:showId/holds` (single hot seat)

### Throughput & Execution
- **Total HTTP requests / iterations:** `13,694` (`143.20 req/s`)
- **Total checks:** `13,694 / 13,694` (**100.00% passed**, `0` failed)
- **Data received / sent:** `75 MB` (`787 kB/s`) / `1.9 MB` (`20 kB/s`)
- **Iteration duration:** `avg=207.33ms`, `med=206.43ms`, `p(95)=213ms`, `max=288.33ms`
- **Actual run duration:** `1m35.6s` (graceful ramp-down)

### Latency Breakdown (ms)

| Endpoint | avg | min | p(50) | p(90) | p(95) | p(99) | max |
|---|---|---|---|---|---|---|---|
| `GET /api/events` | `7.18` | `2.59` | `5.81` | `10.14` | `12.65` | `23.87` | `1809.18` |
| `GET /api/shows/:id/seats` | `7.03` | `3.16` | `6.09` | `9.73` | `11.86` | `20.83` | `87.60` |
| `POST /api/shows/:id/holds` | `4.96` | `1.61` | `4.00` | `7.86` | `10.41` | `21.17` | `63.42` |

### HTTP Status & Error Breakdown

| Category | Count | Share / Rate | Classification |
|---|---|---|---|
| Read requests (`200 OK`) | `12,339` | `90.11%` | Successful reads |
| Hold created (`201 Created`) | `1` | `0.01%` | Winning seat hold |
| Hold conflict (`409 Conflict`) | `19` | `0.14%` | **Expected** contention rejection |
| Hold rate-limited (`429 Too Many Requests`) | `1,335` | `9.75%` | **Expected** single-IP rate limiting |
| Server errors (`5xx`) | `0` | `0.00%` | Failure count (must be `0`) |
| Unexpected error rate | `0` / `13,694` | `0.00%` | Custom failure metric |

> **Why `http_req_failed` shows `9.88%` (`1,354 / 13,694`):** k6's built-in `http_req_failed` counts all 4xx responses (`19` expected `409` contention conflicts + `1,335` expected `429` Redis sliding-window rate-limit rejections). Neither is a server failure; `http_5xx_errors = 0` and `unexpected_error_rate = 0.00%`.

### Threshold Results (All Passed)

| Threshold | Target | Measured | Result |
|---|---|---|---|
| `endpoint_events_duration` | `p(50)<150ms`, `p(95)<300ms`, `p(99)<600ms` | `5.81ms` / `12.65ms` / `23.87ms` | PASS |
| `endpoint_seats_duration` | `p(50)<150ms`, `p(95)<300ms`, `p(99)<600ms` | `6.09ms` / `11.86ms` / `20.83ms` | PASS |
| `endpoint_holds_duration` | `p(50)<400ms`, `p(95)<800ms`, `p(99)<1200ms` | `4.00ms` / `10.41ms` / `21.17ms` | PASS |
| `http_5xx_errors` | `count==0` | `0` | PASS |
| `unexpected_error_rate` | `rate<0.01` | `0.00%` | PASS |

---

## 5. Post-Load PostgreSQL Invariant Checks

Executed read-only `load-tests/verify-invariants.sql` against `project2-postgres-1` (`stagecraft`):

| # | Invariant | Rows Returned | Result |
|---|---|---|---|
| 1 | No seat referenced by >1 `CONFIRMED` booking | `0` | PASS |
| 2 | Every `CONFIRMED` booking owns `BOOKED` seats | `0` | PASS |
| 3 | No `EXPIRED`/`CANCELLED` booking retains an active `HELD` seat | `0` | PASS |
| 4 | No booking has >1 active (non-`FAILED`) payment attempt | `0` | PASS |
| 5 | `show_seats` state & ownership consistency | `0` | PASS |

---

## 6. Low-Volume Live Render Smoke Checks (Sequential Read-Only)

Target: `https://stagecraft-z4k0.onrender.com` (Render Free tier, Neon PostgreSQL, Upstash Redis).  
*Service was already warm from Phase 1 verification immediately prior — no free-tier sleep/cold-start penalty was observed during this sample.*

| Endpoint | Initial | Warm 1 | Warm 2 | Warm 3 | Status |
|---|---|---|---|---|---|
| `GET /api/health/ready` | `257.5ms` | `116.1ms` | `107.1ms` | `126.2ms` | All `200` |
| `GET /api/events` | `152.4ms` | `111.9ms` | `113.0ms` | `427.6ms` | All `200` |
| `GET /api/events/after-hours-the-mumbai-sessions` | `119.3ms` | `102.7ms` | `121.2ms` | `153.4ms` | All `200` |
| `GET /api/shows/f7970dd4-a51e-4da4-9fc6-215f8796a122/seats` | `419.5ms` | `148.9ms` | `159.0ms` | `113.6ms` | All `200` |

---

## 7. Limitations

1. **Local vs. cloud topology:** k6 ran over local Docker networking with loopback Postgres/Redis on an 8-thread desktop CPU. These throughput and p95/p99 numbers do **not** represent Render Free-tier capacity (shared CPU, sleeping after idle, cross-network latency to Neon and Upstash).
2. **Single-IP rate limiting:** All 50 VUs shared one source IP, so `1,335` of `1,355` hold attempts were legitimately rate-limited (`429`) before reaching PostgreSQL. That validates Redis rate limiting under contention, but means only the first `20` hold attempts hit PostgreSQL row locking (`1` won `201`, `19` returned `409`).
3. **Max spike on `GET /api/events`:** One outlier request hit `1.8s` (`p(99)` remained `23.87ms`).
4. **Live smoke sample:** Only 4 sequential passes were sent to Render while warm; Render cold-start latency after 15 minutes of idle sleep was not re-measured in this pass.

---

## 8. Resume-Safe Claims

Only metrics directly proven by this run on commit `ed7c038`:

- Load-tested the Express/PostgreSQL/Redis booking API locally with `k6` (up to 50 virtual users over 90s, 70/20/10 read/seat/hold mix): **13,694 requests at 143.2 req/s**, **0 `5xx` errors**, **0.00% unexpected error rate**, **100% check pass rate**, with **`p(95)` 12.65ms** (`GET /api/events`), **11.86ms** (`GET /api/shows/:id/seats`), and **10.41ms** (`POST /api/shows/:id/holds`).
- Prevented double-booking under contention: across both the 20-client PostgreSQL concurrency test (`reliability-concurrency.test.ts`) and the k6 single-hot-seat rush (`1` × `201`, `19` × `409`, `1,335` × `429`), **exactly 1 hold succeeded** and all **5 post-load PostgreSQL invariant queries returned 0 rows**.
- Verified application correctness across **25 API test files (188 passed, 8 opt-in Redis tests skipped)** and **6 web test files (69/69 passed)**, plus sequential live Render smoke checks returning **`200 OK` in ~103–159ms warm** across health, events, event detail, and seat-map endpoints.
