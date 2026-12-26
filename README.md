# StageCraft

**A full-stack event discovery and real-time seat-booking platform.**

Built as a modular monolith with React, TypeScript, Express, PostgreSQL, Prisma, Redis, Socket.IO, and Razorpay — designed around transactional seat holds, post-commit realtime updates, and RBAC-protected organizer operations.

- **Live Portfolio Demo:** https://stagecraft-z4k0.onrender.com
- **Repository:** https://github.com/17Krish1707/StageCraft
- **Stack:** React 19 · TypeScript · Tailwind CSS 4 · Node.js 22 · Express 4 · PostgreSQL 16 · Prisma 7 · Redis 7 · Socket.IO 4 · Razorpay

<p align="center">
  <a href="https://github.com/17Krish1707/StageCraft/releases/latest/download/stagecraft-launch.mp4">
    <img src="docs/assets/stagecraft-poster.webp" alt="StageCraft launch video poster — click to play" width="820" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/17Krish1707/StageCraft/releases/latest/download/stagecraft-launch.mp4"><strong>Watch the 32-second launch video</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="docs/performance/stagecraft-benchmark-report.md"><strong>Read the benchmark report</strong></a>
</p>

---

## Product Overview

StageCraft covers the complete customer and organizer lifecycle:

- **Public event discovery** — browse published events across Music, Theatre, Comedy, and Dance with dynamic category filtering and INR price ranges.
- **Event details and showtime selection** — inspect venue metadata, event descriptions, and upcoming `ON_SALE` showtimes with live availability counts.
- **Interactive seat maps** — select physical seats grouped by section (e.g., Orchestra, Balcony, Box), aisles, and accessible seating, synchronized in real time via Socket.IO.
- **Temporary seat holds and checkout** — reserve seats for 5 minutes with a countdown timer, create Razorpay payment orders, verify payments, or release holds manually.
- **Customer booking history and ticket pass** — view past and active bookings at `/account/bookings`, recover pending payments, and print clean ticket passes.
- **Organizer venue and seat-layout management** — create venues and generate structured seat layouts with rows, aisles, and accessible seats.
- **Event and showtime management** — create draft events, attach future showtimes with section pricing (stored in minor units / paise), generate per-showtime inventory, and publish when ready.
- **Realtime showtime monitoring and analytics** — monitor seat fill, hold/booked counts, payment transactions, and confirmed revenue with live updates and polling fallback.

---

## Product Screenshots

| Public Discovery | Event Details |
| :---: | :---: |
| ![StageCraft public discovery](docs/assets/stagecraft-discovery.webp) | ![StageCraft event details](docs/assets/stagecraft-event.webp) |
| **Interactive Seat Map (Live Socket.IO)** | **Organizer Console** |
| ![StageCraft live seat map](docs/assets/stagecraft-seat-map.webp) | ![StageCraft organizer console](docs/assets/stagecraft-organizer.webp) |

---

## Architecture

The live portfolio deployment runs as a **single same-origin Render Free web service** serving both the compiled React SPA and the Express API (with embedded hold-expiry and refund-recovery workers), backed by external **Neon PostgreSQL** and **Upstash Redis**. A separate standalone multi-container production topology (`docker-compose.prod.yml` + `deploy/Caddyfile`) also exists in the repository for VPS/Docker deployments with isolated ingress and backend networks.

```mermaid
flowchart LR
  Browser["Browser (React 19 SPA)"]

  subgraph Render["Render Web Service (Same-Origin)"]
    API["Express + TypeScript API\n(static SPA + REST + Socket.IO)"]
    Workers["Embedded Workers\n(Hold Expiry & Refund Recovery)"]
  end

  Neon[("Neon PostgreSQL\n(Prisma 7)")]
  Upstash[("Upstash Redis (TLS)\nRate Limiter + Socket.IO Adapter")]
  Razorpay["Razorpay API\n(Test Mode Orders & Webhooks)"]

  Browser -->|"HTTPS REST /api/*"| API
  Browser <-->|"WebSocket /socket.io/*"| API
  API --> Neon
  API <--> Upstash
  Workers --> Neon
  Workers --> Upstash
  API <--> Razorpay
  Razorpay -->|"Signed Webhooks"| API
```

---

## Core Engineering Features

- **Modular monolith architecture** — clean domain separation under `apps/api/src/modules/` (`auth`, `venues`, `events`, `shows`, `bookings`, `payments`, `organizer`, `admin`, `realtime`, `health`).
- **Physical `Seat` vs. per-showtime `ShowSeat`** — venue seating layouts are modelled once; each showtime generates its own `ShowSeat` inventory with independent status, pricing (`priceMinor` in paise), booking ownership, and hold expiry.
- **5-minute seat holds & atomic state transitions** — bookings move explicitly through `PENDING_HOLD` → `CONFIRMED` / `EXPIRED` / `CANCELLED`, guarded by database constraints (`show_seats_state_consistency`).
- **PostgreSQL row locking & deterministic lock ordering** — multi-seat hold requests lock target rows in deterministic order to avoid deadlocks and guarantee at most one active hold per seat.
- **Idempotency keys** — scoped idempotency (`HOLD_CREATE`, `BOOKING_CONFIRM`, `PAYMENT_ORDER_CREATE`) prevents duplicate bookings or payment orders across client retries.
- **Razorpay order creation & verification** — server-derived totals, signature verification, signed webhook processing, and idempotent payment/refund tracking.
- **Refresh-token rotation & RBAC** — short-lived in-memory access JWTs paired with rotating `HttpOnly` refresh-cookie session families, strict `Origin` checks, and `CUSTOMER` / `ORGANIZER` / `ADMIN` role enforcement.
- **Redis-backed sliding-window rate limiting** — atomic Lua sorted-set limiter shared across instances; fails closed (`503`) in production if Redis disconnects.
- **Socket.IO rooms & post-commit broadcasts** — `seats:updated` events emit to `show:${showtimeId}` rooms only after database transactions commit, with bounded retry/backoff room joins and reconnection reconciliation.
- **Background workers** — hold-expiry worker releases expired holds using fresh database time after lock acquisition; refund-recovery worker retries pending/uncertain refunds safely.
- **Organizer analytics & monitoring** — real SQL aggregations for confirmed revenue, seat inventory counts, and payment transaction status breakdowns scoped by organizer ownership.

---

## Technology Stack

| Technology | Role | Why it was chosen |
| --- | --- | --- |
| React 19 & TypeScript | Frontend UI | Type-safe component architecture for complex seat-map and checkout state |
| Vite 6 | Frontend build & dev server | Fast HMR locally and clean static production bundles |
| Tailwind CSS 4 | Styling | Editorial design tokens with minimal runtime CSS |
| Node.js 22 & Express 4 | Backend API | Mature middleware ecosystem for HTTP, cookies, CORS, and Socket.IO |
| PostgreSQL 16 | Primary database | Strong ACID transactions, row-level locking, and relational invariants |
| Prisma 7 | ORM & migrations | Typed queries, reproducible migrations, and explicit schema mapping |
| Redis 7 | Shared state | Sliding-window rate limiting and Socket.IO pub/sub scaling |
| Socket.IO 4 | Realtime transport | Room-based live seat updates with automatic reconnection |
| Razorpay | Payments (Test Mode) | Order creation, checkout integration, and signed webhook verification |
| Vitest & Supertest | Automated testing | Fast unit, API integration, and PostgreSQL concurrency tests |
| Playwright | End-to-end testing | Real browser verification of organizer and customer flows |
| k6 | Load testing | Reproducible mixed-workload latency and contention benchmarking |
| Docker & Compose | Local & VPS runtime | Consistent PostgreSQL, Redis, API, web, and Caddy stacks |
| GitHub Actions | CI/CD | Automated lint, typecheck, build, API, web, and E2E checks |
| Render / Neon / Upstash | Free portfolio hosting | Zero-cost same-origin web service with managed Postgres and TLS Redis |

---

## Performance and Reliability

Full methodology and raw observations are documented in [docs/performance/stagecraft-benchmark-report.md](docs/performance/stagecraft-benchmark-report.md) (baseline commit `ed7c038`).

> **Measured in a local Docker environment against the StageCraft API, using a 20–50 VU mixed workload. These are not production Render capacity figures.**

| Metric | Measured result |
| --- | ---: |
| Test duration | 90 seconds |
| Virtual users | 20–50 |
| Total requests | 13,694 |
| Throughput | 143.20 req/s |
| Event discovery `p50` / `p95` / `p99` | 5.81 / 12.65 / 23.87 ms |
| Seat reads `p50` / `p95` / `p99` | 6.09 / 11.86 / 20.83 ms |
| Hold writes `p50` / `p95` / `p99` | 4.00 / 10.41 / 21.17 ms |
| HTTP `5xx` | 0 |
| Unexpected error rate | 0% |
| k6 checks | 100% passed |
| SQL invariants | 5/5 passed |

Under single-IP, single-hot-seat contention in that k6 run, hold requests returned **`1` × `201`** (winning hold), **`19` × `409`** (expected contention conflicts), and **`1,335` × `429`** (expected Redis sliding-window rate-limit rejections). HTTP `409` and `429` are intentional protections, not server errors.

**Automated test suites (`ed7c038`, local Docker):**
- **API:** `25/25` files, `188` passed, `8` skipped (the 8 skipped tests are opt-in real-Redis suites gated behind `REQUIRE_REDIS=true`, not failures).
- **Web:** `6/6` files, `69` passed.
- **SQL invariants (`load-tests/verify-invariants.sql`):** `5/5` queries returned `0` rows after the load test.

---

## Security and Reliability Decisions

- Public registration (`/api/auth/register`) always creates `CUSTOMER` accounts; `ORGANIZER` accounts are created only through the explicit provisioning script.
- Passwords are hashed with **Argon2id**.
- Access JWTs stay strictly in JS memory; refresh tokens use rotating `HttpOnly` cookies with session-family revocation.
- Every organizer route enforces both role checks (`ORGANIZER` / `ADMIN`) and resource ownership.
- Ticket prices are always derived server-side from `ShowSeat.priceMinor` — client-supplied totals are never trusted.
- Payment confirmations and refunds verify Razorpay signatures and persist webhook events idempotently.
- Production mode rejects startup if Redis is unavailable and fails closed (`503`) on rate-limited endpoints during Redis disconnects.

---

## Local Setup

### Prerequisites
- Node.js `>= 22` and npm
- Docker Desktop (for local PostgreSQL 16 and Redis 7)

### Steps

```bash
# 1. Install dependencies
npm ci

# 2. Copy the local environment template and fill in local-only dev values
cp .env.example .env

# 3. Start local PostgreSQL and Redis
docker compose up -d postgres redis

# 4. Generate Prisma client and apply migrations to local Docker PostgreSQL
npm run prisma:generate --workspace=@stagecraft/api
cd apps/api && npx prisma migrate deploy && cd ../..

# 5. Start API and web dev servers (separate terminals)
npm run dev:api
npm run dev:web
```

> **Environment safety:** `.env.neon.local` is strictly for private hosted-database configuration and is ignored by Git. Never commit `.env` files, credentials, or hosted connection strings.

### Verification Commands

```bash
npm run test --workspace=@stagecraft/api
npx --workspace=@stagecraft/web vitest run
npm run typecheck
npm run lint
npm run build
```

---

## Portfolio Demo Notes and Limitations

- The live deployment at https://stagecraft-z4k0.onrender.com uses **Razorpay Test Mode** — no real payments are processed.
- The live programme currently contains **4 published events** and **8 future `ON_SALE` showtimes** at **StageCraft Auditorium (Mumbai)** with **0 bookings and ₹0 revenue** (no fabricated sales or customer records).
- Render's free web service sleeps after inactivity, so the first request after idle may experience a cold start.
- Background hold-expiry and refund-recovery workers run embedded inside the Render process and pause while the service sleeps.
- This deployment is intended strictly for portfolio demonstration, not commercial ticket sales.

---

## Project Structure

```text
StageCraft/
├── apps/
│   ├── api/                    # Express + TypeScript API, Prisma schema, workers & tests
│   │   ├── prisma/             # schema.prisma and migrations
│   │   └── src/
│   │       ├── config/         # Environment validation, Prisma & Redis config
│   │       ├── modules/        # auth, venues, events, shows, bookings, payments, organizer, realtime
│   │       ├── scripts/        # Organizer provisioning & DB smoke utilities
│   │       ├── shared/         # Errors, rate limiter, helpers
│   │       ├── workers/        # Hold-expiry & refund-recovery workers
│   │       └── tests/          # Integration, RBAC, payment & concurrency test suites
│   └── web/                    # React 19 + Vite + Tailwind CSS 4 SPA
│       └── src/
│           ├── app/            # Router & app shell
│           ├── components/     # Shared layout & UI primitives
│           ├── features/       # discovery, seat-map, checkout, bookings, auth, organizer
│           ├── lib/            # API client, realtime Socket.IO client & helpers
│           └── types/          # Shared frontend DTO types
├── deploy/                     # Production Caddyfile & host backup/restore scripts
├── docs/
│   ├── assets/                 # Optimized WebP screenshots & launch video poster
│   ├── learning/               # Architecture learning guide
│   └── performance/            # Verified k6 & concurrency benchmark report
├── load-tests/                 # k6 seat-rush script & SQL invariant checks
├── tests/e2e/                  # Playwright end-to-end tests
├── docker-compose.yml          # Local development stack
├── docker-compose.prod.yml     # Standalone production VPS stack
├── render.yaml                 # Render Free portfolio blueprint
└── .github/workflows/ci.yml    # GitHub Actions CI workflow
```

---

## Future Improvements

The following items are planned future work and are **not** yet implemented in the free portfolio deployment:

- Durable, always-on scheduled worker hosting outside the sleeping web dyno.
- Automated off-host PostgreSQL backups and external uptime/error alerting.
- Production-grade OpenTelemetry tracing, structured log aggregation, and metrics dashboards.
- Further frontend code splitting (`manualChunks` / route-level lazy loading) to reduce the initial bundle size.

---

## Demo Video

The 32-second StageCraft launch video will be attached to the GitHub Release after final review:

- **Planned release asset URL:** https://github.com/17Krish1707/StageCraft/releases/latest/download/stagecraft-launch.mp4
- **Poster thumbnail:** [docs/assets/stagecraft-poster.webp](docs/assets/stagecraft-poster.webp)
