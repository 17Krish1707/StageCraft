# Phase 0: Product Discovery & Architecture Blueprint
**Project:** Stagecraft — High-Concurrency Event Ticket Booking Platform  
**Status:** Phase 0 — Planning & Review Only (No application code written, no dependencies installed)

---

## Part 1: Product Design & Visual Direction

### 1.1 Brand & Visual Direction (**Stagecraft**)
- **Positioning:** An editorial, high-craft cultural ticketing platform for concerts, theater, independent festivals, and live talks. Instead of feeling like a sterile SaaS admin panel or a cluttered ticket reseller, Stagecraft treats every event like a curated magazine feature and every seat map like an architectural blueprint.
- **Visual Metaphor:** *Playbill meets Swiss Typography & Architectural Drafting.*
  - **Discovery pages** feel editorial: generous whitespace, asymmetric magazine grids, bold display serif/sans pairings, subtle paper warmth, and crisp metadata pills.
  - **Seat selection** feels tactile and spatial: a high-contrast drafting canvas with zoom/pan, clear stage orientation, and unmistakable seat states (`AVAILABLE`, `SELECTED_BY_YOU`, `HELD_BY_OTHERS`, `BOOKED`), with accessibility (`is_accessible`) modeled as an independent seat property rather than an inventory status.
  - **Organizer console** feels like a purpose-built production control room: dense only where operational telemetry matters (live fill rate, hold-to-conversion funnel, revenue in ₹), with clean tabular typography (`tabular-nums`) and zero decorative clutter.

### 1.2 Color Palette & Typography
- **Palette (Light Editorial Surface + High-Contrast Ink):**
  - **Canvas / Background:** Warm Alabaster `#FAF8F5`
  - **Elevated Surface:** Pure Paper `#FFFFFF` with hairline borders `#E6E1D8`
  - **Primary Ink:** Deep Charcoal `#141413`
  - **Secondary Ink:** Slate Stone `#5C5953`
  - **Primary Accent (Action / Stage):** Vermilion `#D9381E`
  - **Seat State Semantics (Color + Shape/Pattern for colorblind safety):**
    - `AVAILABLE`: `#FFFFFF` fill, `#141413` 1.5px stroke
    - `SELECTED_BY_YOU`: `#D9381E` fill, white checkmark/ring
    - `HELD_BY_OTHERS`: `#E8DFCA` fill with diagonal hatch pattern (amber/sand)
    - `BOOKED`: `#C7C2B8` fill, muted `×` or solid filled dot (non-interactive)
    - `ACCESSIBLE`: `#1D4ED8` outline badge with wheelchair icon
- **Typography:**
  - **Display / Event Titles:** `Instrument Serif` or `Fraunces` (editorial warmth and authority)
  - **UI / Body:** `Plus Jakarta Sans` or `Inter` (clean legibility at small sizes)
  - **Monospace / Seat Codes, Timers, Prices, IDs:** `JetBrains Mono` with `font-variant-numeric: tabular-nums` so countdown timers (`04:59`) and `₹1,500` prices align cleanly without horizontal jitter.

### 1.3 Spacing & Component Principles
- **8px Spatial Grid:** Base unit `4px`, primary rhythm `8px / 16px / 24px / 48px / 96px`.
- **No Generic Card Soup:** Event discovery uses a **lead hero feature** + **editorial list/grid hybrid** with asymmetric proportions rather than uniform 3-column SaaS cards.
- **Hairline Borders over Heavy Shadows:** Use `1px solid #E6E1D8` borders and subtle hover elevation rather than drop-shadow-heavy boxes.
- **Sticky Action Bar in Checkout:** On seat selection, the selected seats, live hold countdown, and primary CTA remain anchored at the bottom/side without scrolling away.

### 1.4 Customer-Facing Pages
1. **Editorial Discovery Home (`/`):** Featured curated event hero, category/city/date filter bar, upcoming events schedule.
2. **Event Detail & Showtimes (`/events/:slug`):** Editorial story, venue details, pricing tiers in `₹`, showtime selector, and "Select Seats" CTA.
3. **Interactive Seat Map (`/events/:slug/shows/:showId/seats`):** Spatial SVG seat map, zoom/pan controls, section legend, live hold countdown, seat summary drawer.
4. **Checkout & Simulated Payment (`/checkout/:bookingId`):** Hold timer banner, attendee summary, simulated payment outcome selector (`Success`, `Definite Decline`, `Ambiguous Network Timeout`), idempotent "Confirm & Pay" button.
5. **Booking Confirmation & Ticket Pass (`/bookings/:bookingId`):** Confirmed ticket view with booking reference, seat breakdown, and printable pass layout.
6. **My Bookings (`/account/bookings`):** Active holds, upcoming confirmed tickets, cancelled/expired history.
7. **Auth (`/login`, `/register`):** Clean split-screen editorial sign-in/sign-up (public registration always creates `CUSTOMER` accounts).

### 1.5 Organizer-Facing Pages
1. **Organizer Overview (`/organizer`):** Live operational pulse — active holds right now, tickets sold today, revenue in `₹`, upcoming shows needing attention.
2. **Events Manager (`/organizer/events`):** Create/edit events, publish/unpublish, manage showtimes.
3. **Venue & Seat Map Builder (`/organizer/venues` & `/organizer/venues/:id/builder`):** Parametric section/row/seat grid generator with live visual SVG preview and accessible seat tagging. (CSV/JSON import is deferred.)
4. **Showtime Live Monitor (`/organizer/shows/:showId/monitor`):** Real-time seat map view showing live holds vs. booked seats, booking ledger, and conversion metrics.
5. **Analytics (`/organizer/analytics`):** Conversion funnel (Hold → Confirmed vs. Expired), sales velocity over time, section utilization.

### 1.6 Responsive Behaviour
- **Desktop (`>= 1024px`):** Side-by-side seat map (70%) and sticky summary/checkout rail (30%). Multi-column editorial discovery.
- **Tablet (`768px - 1023px`):** Full-width seat map with collapsible bottom summary drawer.
- **Mobile (`< 768px`):** Pinch-to-zoom seat map with floating zoom controls (`+`, `-`, `Reset`), sticky bottom bar showing `2 seats • ₹3,000` + `Hold Seats` button, single-column editorial feed.

### 1.7 Important Interactions & Micro-interactions
- **Seat Hover/Focus:** Shows floating tooltip with `Section • Row • Seat • ₹Price • Status`.
- **Seat Hold Acquisition:** Click → loading state on CTA → crisp transition to "Held for 05:00" with live ticking `tabular-nums` countdown synced to server `expiresAt`.
- **Real-Time Seat Updates:** When another user holds, releases, or books a seat, that seat subtly pulses once and transitions to `HELD_BY_OTHERS`, `AVAILABLE`, or `BOOKED`. If a user had it selected locally (before clicking Hold), a non-intrusive toast explains: *"Seat A12 was just taken by another guest."*
- **Hold Expiration Warning:** At `00:60` remaining, timer shifts to amber; at `00:00`, modal/banner explains hold expired and offers "Return to Seat Map" without losing context.

### 1.8 Loading, Empty, Error & Success States
- **Loading:** Editorial skeleton blocks matching exact layout dimensions.
- **Empty:** Contextual guidance (e.g., *"No upcoming shows match 'Jazz' — clear filters or explore all events"*).
- **Error:** Actionable recovery (e.g., `409 Conflict` when seats are taken highlights the exact conflicting seats on the map; ambiguous payment timeout offers a safe "Retry Confirmation" using the same idempotency key).
- **Success:** Clear confirmation state with booking reference, seat list, and next steps.

### 1.9 Accessibility Considerations
- **Keyboard Navigation:** Arrow keys or Tab navigation across seat map sections/seats, `Enter`/`Space` to select, `aria-label="Section A, Row 2, Seat 5, ₹1,500, Available"`.
- **Colorblind Safety:** Never rely on color alone; pair colors with distinct icons/patterns (diagonal hatch for held, `×` for booked, checkmark for yours).
- **Reduced Motion:** Respect `prefers-reduced-motion` for pulse animations and transitions.
- **Focus Management:** Trap focus inside modals; announce real-time seat conflicts via `aria-live="polite"`.

---

## Part 2: Architecture & Engineering Blueprint

### 1. Product Problem & Target Users
- **Problem:** High-demand ticketed events suffer from race conditions when multiple customers attempt to reserve the same seats simultaneously. Naive "check-then-insert" logic causes double-bookings, overselling, and poor user trust.
- **Target Users:**
  1. **Customers (Ticket Buyers):** Discover events, pick exact seats, hold them briefly while completing checkout, and manage their tickets.
  2. **Organizers (Event Creators / Venue Managers):** Provisioned via invite/admin/seed; define venues via parametric grid generation, publish events/showtimes, monitor live seat inventory, and inspect sales/conversion analytics.

### 2. Core Features & Explicit MVP Boundaries
- **In Scope (MVP):**
  - Customer registration/login + Organizer/Admin authentication with in-memory JWT access tokens and rotating `HttpOnly` refresh cookies.
  - Organizer venue creation via parametric section/row/seat grid generator with visual preview.
  - Event & showtime publishing with per-section or per-seat pricing in `INR` (`price_minor`).
  - Customer event discovery, filtering, and event detail pages.
  - Interactive SVG seat map with best-effort real-time availability updates (Socket.IO) + reconnect reconciliation.
  - Atomic multi-seat temporary hold (`300s` default TTL, max 6 seats) backed by PostgreSQL transactions + deterministic row locks.
  - Simulated payment checkout with scoped idempotency keys (`HOLD_CREATE` and `BOOKING_CONFIRM`), explicit definite decline vs. ambiguous network timeout simulation.
  - Safe hold expiration (lazy SQL `NOW()` checks + bounded `FOR UPDATE SKIP LOCKED` sweeper) and manual hold release.
  - Customer booking history and Organizer live monitor/analytics.
- **Explicitly Out of Scope (Post-MVP):**
  - Real payment gateway integration (Razorpay/Stripe webhooks) — *simulated in MVP*.
  - CSV/JSON venue layout import.
  - Dynamic surge pricing, resale marketplace, or ticket transfers.
  - General Admission (unassigned standing) — *MVP focuses on assigned seating*.
  - Transactional outbox for Socket.IO guaranteed delivery (documented as future enhancement).
  - Microservices, Kubernetes, or multi-region active-active databases.

### 3. Customer & Organizer User Journeys
- **Customer Journey:**
  `Browse Home` → `Filter/Open Event` → `Pick Showtime` → `View Live Seat Map` → `Select 1–6 Seats` → `Acquire Atomic Hold (5 min)` → `Checkout (Simulated Payment)` → `Booking Confirmed` → `View in My Bookings` *(or if timer expires / user cancels → booking becomes `EXPIRED`/`CANCELLED` and seats return to `AVAILABLE`)*.
- **Organizer Journey:**
  `Login as Organizer` → `Generate Venue Seat Grid & Preview` → `Create Event & Attach Showtimes` → `Publish Event` → `Monitor Live Holds & Bookings` → `Inspect Conversion Analytics`.

### 4. Complete Screen Inventory
| Role | Route | Screen Name | Primary Purpose |
| :--- | :--- | :--- | :--- |
| Public/Customer | `/` | Discovery Home | Curated editorial event feed & search |
| Public/Customer | `/events/:slug` | Event Detail | Event info, venue, showtimes |
| Public/Customer | `/events/:slug/shows/:showId/seats` | Seat Map | Interactive seat selection & hold |
| Customer | `/checkout/:bookingId` | Checkout | Countdown, simulated payment, confirm |
| Customer | `/bookings/:bookingId` | Ticket Pass | Confirmed booking details & reference |
| Customer | `/account/bookings` | My Bookings | Active holds, confirmed & expired bookings |
| Auth | `/login`, `/register` | Authentication | Sign in / customer registration |
| Organizer | `/organizer` | Console Overview | Key metrics & active showtimes |
| Organizer | `/organizer/events` | Events Manager | CRUD events & showtimes |
| Organizer | `/organizer/venues/:id/builder` | Venue Builder | Parametric grid generator & visual preview |
| Organizer | `/organizer/shows/:showId/monitor` | Live Monitor | Real-time seat status & booking ledger |
| Organizer | `/organizer/analytics` | Analytics | Hold conversion, revenue (`₹`), utilization |

### 5. Booking & Seat State Machines

#### ShowSeat State Machine (Current Inventory State Only)
Only `AVAILABLE`, `HELD`, and `BOOKED` exist as `ShowSeat` states. Confirmed bookings **cannot** be cancelled in the MVP (`BOOKED` is terminal for a showtime). Only `PENDING_HOLD` bookings can be released by the user or expired, returning their `ShowSeat` rows to `AVAILABLE`. Accessibility (`is_accessible`) is an independent boolean property on `seats`, not an inventory status.

```mermaid
stateDiagram-v2
    [*] --> AVAILABLE : Showtime initialized
    AVAILABLE --> HELD : Hold acquired (atomic tx + lock)
    HELD --> BOOKED : Payment confirmed (before expires_at)
    HELD --> AVAILABLE : User releases hold OR Hold expires
```

#### Booking State Machine
```mermaid
stateDiagram-v2
    [*] --> PENDING_HOLD : Hold request succeeds
    PENDING_HOLD --> CONFIRMED : Simulated payment succeeds (idempotent, terminal in MVP)
    PENDING_HOLD --> EXPIRED : Hold TTL elapsed (sweeper / lazy expiry)
    PENDING_HOLD --> CANCELLED : User releases pending hold / cancels checkout
```

### 6. PostgreSQL Entity & Relationship Proposal

```mermaid
erDiagram
    users ||--o{ refresh_sessions : "owns"
    users ||--o{ events : "organizes"
    users ||--o{ bookings : "places"
    users ||--o{ idempotency_keys : "scopes"
    venues ||--o{ seats : "contains"
    venues ||--o{ events : "hosts"
    events ||--o{ showtimes : "has"
    showtimes ||--o{ show_seats : "instantiates"
    seats ||--o{ show_seats : "maps to"
    showtimes ||--o{ bookings : "receives"
    bookings ||--o{ booking_items : "includes"
    show_seats ||--o{ booking_items : "referenced in history"
    bookings ||--o{ payment_attempts : "tracks"

    users {
        uuid id PK
        string email UK
        string password_hash
        string name
        enum role "CUSTOMER | ORGANIZER | ADMIN"
        timestamp created_at
    }
    refresh_sessions {
        uuid id PK
        uuid user_id FK
        string token_hash UK
        uuid family_id
        timestamp expires_at
        timestamp revoked_at "nullable"
        uuid replaced_by_id "nullable"
        timestamp created_at
    }
    venues {
        uuid id PK
        uuid organizer_id FK
        string name
        string city
        jsonb layout_metadata
    }
    seats {
        uuid id PK
        uuid venue_id FK
        string section
        string row_label
        string seat_number
        int x
        int y
        boolean is_accessible
    }
    events {
        uuid id PK
        uuid organizer_id FK
        uuid venue_id FK
        string slug UK
        string title
        string category
        text description
        enum status "DRAFT | PUBLISHED | ARCHIVED"
    }
    showtimes {
        uuid id PK
        uuid event_id FK
        timestamp starts_at
        int hold_duration_seconds
        enum status "SCHEDULED | ON_SALE | CLOSED"
    }
    show_seats {
        uuid id PK
        uuid showtime_id FK
        uuid seat_id FK
        int price_minor "integer paise"
        string currency_code "INR"
        enum status "AVAILABLE | HELD | BOOKED"
        uuid current_booking_id FK "nullable"
        timestamp hold_expires_at "nullable"
        int version
    }
    bookings {
        uuid id PK
        uuid user_id FK
        uuid showtime_id FK
        enum status "PENDING_HOLD | CONFIRMED | EXPIRED | CANCELLED"
        int total_minor "integer paise"
        string currency_code "INR"
        timestamp expires_at
        timestamp created_at
        timestamp confirmed_at "nullable"
    }
    booking_items {
        uuid id PK
        uuid booking_id FK
        uuid show_seat_id FK
        int price_minor "integer paise"
        string currency_code "INR"
    }
    payment_attempts {
        uuid id PK
        uuid booking_id FK
        string idempotency_key
        enum status "SUCCEEDED | FAILED"
        string simulated_outcome "SUCCESS | DECLINED | AMBIGUOUS_TIMEOUT"
        timestamp created_at
    }
    idempotency_keys {
        uuid id PK
        uuid user_id FK
        enum scope "HOLD_CREATE | BOOKING_CONFIRM"
        string idempotency_key
        string request_hash
        int response_status
        jsonb response_body
        timestamp created_at
    }
```

#### Authoritative Relationship & Database Invariants
- **`show_seats.current_booking_id` vs. `booking_items`:**
  - `show_seats.current_booking_id` is the **authoritative, mutable ownership pointer** for the *current* `HELD` or `BOOKED` state of a seat. When a seat is `AVAILABLE`, `current_booking_id` is `NULL`.
  - `booking_items` is the **immutable historical audit log** of which `show_seats` belonged to each `booking` (including `EXPIRED` and `CANCELLED` bookings). A `show_seat` may appear in multiple historical `booking_items` rows over time, but can have at most **one** `current_booking_id` at any instant.
- **Note on PostgreSQL Partial Indexes:** We explicitly **do not** propose a PostgreSQL partial unique index on `booking_items` filtered by `bookings.status`, because PostgreSQL partial index predicates cannot reference columns from another table via joins.
- **Invariants Enforced by PostgreSQL:**
  - `UNIQUE (showtime_id, seat_id)` on `show_seats` — one inventory row per seat per showtime.
  - `UNIQUE (booking_id, show_seat_id)` on `booking_items` — a booking cannot list the same seat twice.
  - `UNIQUE (user_id, scope, idempotency_key)` on `idempotency_keys` — scoped idempotency uniqueness.
  - `UNIQUE (token_hash)` on `refresh_sessions` — unique refresh token hashes.
  - `CHECK (price_minor >= 0)` on `show_seats`, `booking_items`, and `CHECK (total_minor >= 0)` on `bookings`.
  - `CHECK` constraint on `show_seats` state/pointer consistency:
    ```sql
    CHECK (
      (status = 'AVAILABLE' AND current_booking_id IS NULL AND hold_expires_at IS NULL) OR
      (status = 'HELD' AND current_booking_id IS NOT NULL AND hold_expires_at IS NOT NULL) OR
      (status = 'BOOKED' AND current_booking_id IS NOT NULL AND hold_expires_at IS NULL)
    )
    ```
  - Indexes: `INDEX (showtime_id, status)` and `INDEX (status, hold_expires_at)` on `show_seats`; `INDEX (status, expires_at)` on `bookings` (for the sweeper).
- **Invariants Maintained Transactionally by Application Logic:**
  - `show_seats.current_booking_id` only points to a `bookings` row whose `status` is `PENDING_HOLD` (when `show_seats.status = 'HELD'`) or `CONFIRMED` (when `show_seats.status = 'BOOKED'`), except during the brief window before the sweeper marks an overwritten stale `PENDING_HOLD` booking as `EXPIRED`.
  - Valid state machine transitions and `booking.total_minor === SUM(booking_items.price_minor)`.

### 7. API Endpoint Proposal (Key Endpoints)

| Method & Path | Auth | Purpose |
| :--- | :--- | :--- |
| `POST /api/auth/register` | Public | Register a new `CUSTOMER` account (ignores/rejects any `role` field) |
| `POST /api/auth/login` | Public | Return short-lived JWT access token + set rotating `HttpOnly` refresh cookie |
| `POST /api/auth/refresh` | Cookie + Origin check | Rotate refresh token (hash-verified in DB), return new in-memory access token |
| `POST /api/auth/logout` | Cookie + Origin check | Revoke current `refresh_sessions` row and clear cookie |
| `GET /api/events` | Public | List published events (filter by category, city, date) |
| `GET /api/events/:slug` | Public | Event details + showtimes |
| `GET /api/shows/:showId/seats` | Public | Read-only seat map state (derives effective `AVAILABLE` when `status = 'HELD' AND hold_expires_at < NOW()` without mutating rows) |
| `POST /api/shows/:showId/holds` | Customer | Atomically hold 1–6 seats (`Idempotency-Key` header, scope `HOLD_CREATE`) |
| `DELETE /api/bookings/:bookingId/hold` | Customer | Explicitly release an active hold |
| `POST /api/bookings/:bookingId/confirm` | Customer | Simulated payment + atomic confirmation (`Idempotency-Key` header, scope `BOOKING_CONFIRM`) |
| `GET /api/bookings/me` | Customer | List user's bookings and active holds |
| `POST /api/organizer/venues` | Organizer | Create venue + parametric grid-generated seats |
| `POST /api/organizer/events` | Organizer | Create event + showtimes (generates `show_seats`) |
| `GET /api/organizer/shows/:showId/monitor` | Organizer | Live seat status + booking ledger |
| `GET /api/organizer/analytics` | Organizer | Conversion funnel, revenue (`INR`), fill rate |

**Example: `POST /api/shows/:showId/holds`**
- **Headers:** `Authorization: Bearer <in-memory-jwt>`, `Idempotency-Key: 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d`
- **Request:**
  ```json
  {
    "showSeatIds": ["ss_01", "ss_02"]
  }
  ```
- **Response `201 Created`:**
  ```json
  {
    "bookingId": "bk_789",
    "status": "PENDING_HOLD",
    "expiresAt": "2026-12-18T16:15:00.000Z",
    "totalMinor": 300000,
    "currencyCode": "INR",
    "seats": [
      { "showSeatId": "ss_01", "label": "A-101", "priceMinor": 150000, "currencyCode": "INR" },
      { "showSeatId": "ss_02", "label": "A-102", "priceMinor": 150000, "currencyCode": "INR" }
    ]
  }
  ```
- **Response `409 Conflict` (seat unavailable OR idempotency key reused with different payload):**
  ```json
  {
    "error": "SEATS_UNAVAILABLE",
    "message": "One or more selected seats are no longer available.",
    "conflictingSeatIds": ["ss_02"]
  }
  ```

### 8. Concurrency, Lock Ordering & Idempotency Strategy

#### PostgreSQL as Source of Truth
All seat ownership and booking transitions execute inside `prisma.$transaction` using explicit SQL `FOR UPDATE` locks.

#### Consistent Lock Ordering (Deadlock Prevention)
Every operation that locks both `bookings` and `show_seats` **must** follow one global lock hierarchy: **`bookings` first, then `show_seats` in deterministic `id ASC` order**.

1. **Hold Acquisition (`POST /api/shows/:showId/holds`):**
   - Only locks `show_seats` (never waits on an existing `bookings` row).
   - Sort `showSeatIds` lexicographically (`id ASC`) and lock:
     ```sql
     SELECT id, status, hold_expires_at, current_booking_id, price_minor, currency_code
     FROM show_seats
     WHERE showtime_id = $1 AND id = ANY($2::uuid[])
     ORDER BY id ASC
     FOR UPDATE;
     ```
   - A seat is holdable **only if** `status = 'AVAILABLE'` **OR** (`status = 'HELD' AND hold_expires_at < NOW()`).
   - If *any* seat fails, `ROLLBACK` and return `409 Conflict` (atomic all-or-nothing).
   - **Replacing an expired hold safely (No Lock-Order Cycle):** If a seat had `status = 'HELD' AND hold_expires_at < NOW()`, hold acquisition inserts the new `PENDING_HOLD` booking and overwrites `show_seats.current_booking_id = newBooking.id` and `hold_expires_at = NOW() + interval` directly—**without** locking or updating the old `bookings` row. Leaving the stale `PENDING_HOLD` booking row untouched avoids a `show_seats -> bookings` lock cycle against the sweeper (`bookings -> show_seats`). The sweeper will later mark that stale booking `EXPIRED` without touching the newly overwritten `show_seats`.

2. **Booking Confirmation (`POST /api/bookings/:bookingId/confirm`):**
   - **Booking-first:** Lock `bookings` row `FOR UPDATE`.
   - Verify `booking.user_id === currentUser.id`, `booking.status === 'PENDING_HOLD'`, and `booking.expires_at > NOW()`.
   - **Sorted-seats second:** Lock all `show_seats` linked via `booking_items` ordered by `show_seats.id ASC` `FOR UPDATE`.
   - Verify **every** seat still has `status = 'HELD'`, `current_booking_id === booking.id`, and `hold_expires_at > NOW()`.
   - Update `show_seats` to `status = 'BOOKED'`, `hold_expires_at = NULL`, and `bookings` to `status = 'CONFIRMED'`, `confirmed_at = NOW()`.

3. **Explicit Hold Release (`DELETE /api/bookings/:bookingId/hold`):**
   - **Booking-first** (`FOR UPDATE`), then **sorted-seats** (`ORDER BY id ASC FOR UPDATE`).
   - Release only `show_seats` where `current_booking_id = booking.id AND status = 'HELD'`, and mark `booking.status = 'CANCELLED'`.

#### Scoped Idempotency & Simulated Payment Scenarios
- **Two Separate Scopes:** `HOLD_CREATE` (`POST /holds`) and `BOOKING_CONFIRM` (`POST /confirm`), stored in `idempotency_keys` keyed by `(user_id, scope, idempotency_key)` with a SHA-256 `request_hash`.
- **Atomic Claim & Retry Behaviour (No Check-Then-Insert):**
  - Inside the transaction, **atomically claim** the key first using `INSERT INTO idempotency_keys (user_id, scope, idempotency_key, request_hash, ...) VALUES (...) ON CONFLICT (user_id, scope, idempotency_key) DO NOTHING RETURNING id`.
  - If the insert returns a row, this request owns the claim, executes the mutation, updates `response_status`/`response_body` on the `idempotency_keys` row, and commits.
  - If `ON CONFLICT` triggers (0 rows returned), read the existing row (`FOR SHARE` or after it commits):
    - If `request_hash` **matches**: return the stored `response_status` and `response_body` without re-running mutations.
    - If `request_hash` **differs**: return `409 Conflict` (`IDEMPOTENCY_KEY_CONFLICT`).
- **Simulated Payment Outcomes (`POST /confirm`):**
  1. `SUCCESS`: Records `payment_attempts (SUCCEEDED)`, confirms booking, saves `idempotency_keys`, commits, returns `200 OK`.
  2. `DECLINED` *(Definite Failure)*: Records `payment_attempts (FAILED)`, leaves `booking` in `PENDING_HOLD` (if not expired) so the user can retry with a new `Idempotency-Key` and another payment method; returns `402 Payment Required` / `400`.
  3. `AMBIGUOUS_TIMEOUT` *(Simulated Lost Response)*: Server executes and **commits** the `CONFIRMED` booking, `payment_attempts (SUCCEEDED)`, and `idempotency_keys` in PostgreSQL, then simulates a dropped connection / `504 Gateway Timeout` before the client receives the response. When the client retries `POST /confirm` with the **same `Idempotency-Key`**, the server returns the persisted `200 OK` confirmation without duplicating the booking or payment attempt.

### 9. Temporary Hold & Expiration Strategy
We explicitly separate **database correctness** from **eventual UI cleanup**:
1. **Database Correctness (Immediate via SQL `NOW()`):**
   - Every read (`GET /seats`), hold (`POST /holds`), and confirm (`POST /confirm`) evaluates expiration against PostgreSQL `NOW()` (never Node.js server clock).
   - `GET /api/shows/:showId/seats` is strictly **read-only**: it derives effective availability in SQL (`CASE WHEN status = 'HELD' AND hold_expires_at < NOW() THEN 'AVAILABLE' ELSE status END`) without mutating `show_seats` rows.
   - An expired hold (`hold_expires_at < NOW()`) is **immediately** unavailable for confirmation and **immediately** eligible to be claimed by a new hold—even if the background sweeper has not run yet.
2. **Eventual UI & Record Cleanup (Bounded Sweeper):**
   - Every 10–15 seconds, a background sweeper runs in bounded batches:
     1. Select expired `PENDING_HOLD` bookings using **`FOR UPDATE SKIP LOCKED`**:
        ```sql
        SELECT id, showtime_id
        FROM bookings
        WHERE status = 'PENDING_HOLD' AND expires_at < NOW()
        ORDER BY expires_at ASC
        LIMIT 100
        FOR UPDATE SKIP LOCKED;
        ```
     2. For each batch, collect associated `show_seat_id`s from `booking_items` and lock those `show_seats` in deterministic `id ASC` order (`FOR UPDATE`).
     3. Release **only** seats whose `current_booking_id` still matches the booking being expired (`WHERE id = ANY(...) AND current_booking_id = booking.id AND status = 'HELD'`), setting `status = 'AVAILABLE'`, `current_booking_id = NULL`, `hold_expires_at = NULL`.
     4. Mark the booking `status = 'EXPIRED'` in the same transaction.
     5. **Why this never releases a newer user's hold:** If User B already overwrote `show_seats.current_booking_id = bk_userB`, the `WHERE current_booking_id = bk_userA` guard skips that seat, while `bk_userA` is cleanly marked `EXPIRED`.
   - After `COMMIT`, emit Socket.IO `seats:updated` for any seats that were actually released.

### 10. Redis Responsibilities & Failure Behaviour
- **Authoritative Boundary:** PostgreSQL is the sole source of truth for seat ownership, booking state, and expiry timestamps. Redis is **never** used for seat locks.
- **What Redis IS used for:**
  1. **Socket.IO Redis Adapter (`@socket.io/redis-adapter`):** Fans out real-time seat updates across API instances.
  2. **Rate Limiting:** Sliding-window rate limits per IP/user on `POST /holds` and `POST /auth/*`.
  3. **Short-lived Read Cache (Optional):** Public event listings (`GET /events`).
- **Failure Behaviour & MVP Deployment Assumptions:**
  - If Redis is unavailable, PostgreSQL holds/confirmations continue operating with full ACID correctness.
  - The rate limiter falls back to an **in-memory** limiter with a logged warning. **Explicit caveat:** an in-memory fallback is **per-process** and is **not globally consistent across multiple API instances**. In MVP, we assume a single API container (or sticky/single-node deployment) when Redis is degraded, and rely on Redis for global rate-limit consistency in multi-instance setups.

### 11. Real-Time Seat Availability Strategy
- **Socket.IO Rooms:** Clients viewing `/events/:slug/shows/:showId/seats` join `show:${showId}`.
- **Post-Commit Emission Only:** `seats:updated` events are emitted **only after** the PostgreSQL transaction commits (never inside a transaction).
- **Best-Effort Delivery & Reconciliation:** Socket.IO delivery is explicitly **best-effort** (no guaranteed delivery). On `connect` / `reconnect`, clients refetch `GET /api/shows/:showId/seats` to reconcile any missed deltas. A transactional outbox pattern can be added post-MVP if guaranteed event delivery is required.

### 12. Authentication & Authorization Approach
- **Registration Security:** `POST /api/auth/register` **always** assigns `role = 'CUSTOMER'` and ignores/rejects any `role` field in the request body. `ORGANIZER` and `ADMIN` accounts are seeded via `prisma/seed.ts` using **environment-provided credentials** (never hardcoded passwords).
- **Token & Session Architecture:**
  - **Access Token:** Short-lived JWT (e.g., 15 minutes), returned in the JSON response body and stored **only in memory** on the React frontend (never `localStorage` or `sessionStorage`).
  - **Refresh Token:** Opaque cryptographically random token stored in an `HttpOnly`, `Secure` (in HTTPS/prod), `SameSite=Lax` cookie.
  - **Same-Site Deployment Requirement:** Because the refresh token uses `SameSite=Lax` cookies on `POST /api/auth/refresh` and `POST /api/auth/logout`, the frontend and API must be served from the **same site** (same registrable domain, or via a reverse proxy / Vite dev proxy routing `/api` to the API) so the browser attaches the refresh cookie on XHR/fetch requests.
  - **PostgreSQL Persistence & Rotation:** Only the SHA-256 `token_hash` is persisted in `refresh_sessions` alongside `family_id`, `expires_at`, `revoked_at`, and `replaced_by_id`. Every `POST /auth/refresh` rotates the token (revoking the old one and issuing a new one in the same `family_id`). If a revoked token is reused (theft indicator), the entire `family_id` is revoked.
  - **Logout & Revocation:** `POST /auth/logout` marks the session `revoked_at = NOW()` and clears the cookie.
  - **CSRF / Origin Protection:** Cookie-authenticated endpoints (`/auth/refresh`, `/auth/logout`) validate `Origin` / `Referer` headers against the allowed frontend origin in addition to `SameSite=Lax`.
- **RBAC & Ownership:** `requireAuth`, `requireRole('ORGANIZER')`, and strict DB-level ownership checks (`event.organizer_id === req.user.id`, `booking.user_id === req.user.id`).

### 13. Security Risks & Mitigations
| Risk | Mitigation |
| :--- | :--- |
| **Double-booking race condition** | Postgres `SELECT ... FOR UPDATE` in deterministic order + atomic transaction |
| **Lock-order deadlock** | Global `bookings -> show_seats (id ASC)` lock hierarchy; hold acquisition never locks prior bookings |
| **Privilege escalation on signup** | Public `/register` hardcodes `role = 'CUSTOMER'` |
| **XSS / Token theft** | Access token in memory only; refresh token in `HttpOnly` cookie with hash-only DB storage + rotation |
| **CSRF on refresh/logout** | `SameSite=Lax` cookie + strict `Origin`/`Referer` verification |
| **IDOR** | Strict `user_id` / `organizer_id` ownership checks in every query |
| **Seat hoarding / Bot scalping** | Max 6 seats per hold, max active holds per user, Redis rate limiting |
| **Client-side price tampering** | Server ignores client totals; sums `show_seats.price_minor` in Postgres |
| **Idempotency replay / double charge** | Scoped `idempotency_keys` (`HOLD_CREATE`, `BOOKING_CONFIRM`) with `request_hash` verification |

### 14. Testing & Performance Measurement Strategy
1. **Unit Tests (Vitest):** State transitions, `price_minor` calculations, seat sorting, `request_hash` generation, Zod schemas.
2. **Integration & Concurrency Tests (Vitest + Supertest + Real PostgreSQL):**
   - *Never mock Postgres for concurrency tests.*
   - **20-Way Contention Test:** `Promise.all` of 20 concurrent `POST /holds` for the same seat → assert exactly `1` returns `201` and `19` return `409`.
   - **Opposite-Order Deadlock Test:** Concurrent `POST /holds` for `[ss_01, ss_02]` and `[ss_02, ss_01]` → zero deadlocks, `1` succeeds, `1` gets `409`.
   - **Sweeper vs. Hold Race Test:** Expired hold on `ss_01` replaced by User B concurrently with sweeper run → User B's hold remains intact, User A's booking becomes `EXPIRED`.
   - **Ambiguous Timeout & Idempotency Test:** `POST /confirm` with `AMBIGUOUS_TIMEOUT` followed by retry with same `Idempotency-Key` → returns `200 CONFIRMED` with single `payment_attempts` row.
3. **End-to-End Tests (Playwright):** Two browser contexts on the same seat map; User 1 holds seat, User 2 sees live update, User 1 completes simulated payment.
4. **k6 Measurement Plan (No Unmeasured Claims):**
   - Instead of assuming throughput numbers, we will run a `k6` contention script (`load-tests/k6-seat-rush.js`) against Dockerized `api + postgres + redis` and **measure and report actual results** after Milestone 6:
     - p50 / p95 / p99 response times for `GET /seats` and `POST /holds`.
     - HTTP `201` vs `409` vs `429` vs `5xx` breakdown.
     - Post-run SQL invariant verification (0 duplicate `current_booking_id` or double-booked `booking_items` for overlapping confirmed bookings).

### 15. Deployment Architecture
- **Local & Staging (Docker Compose):**
  - `web`: React + Vite bundle (Vite dev server locally, Nginx static serving in production-like compose).
  - `api`: Node.js + Express + Socket.IO modular monolith container.
  - `postgres`: PostgreSQL 16 with persistent volume.
  - `redis`: Redis 7 for Socket.IO adapter & rate limiting.
- **MVP Assumption:** Single `api` instance by default; horizontally scalable behind a reverse proxy when Redis is healthy for Socket.IO adapter and rate limiting.

### 16. Suggested Folder Structure (npm workspaces)
```text
stagecraft/
├── package.json                 # npm workspaces: ["apps/api", "apps/web"]
├── docker-compose.yml
├── apps/
│   ├── api/
│   │   ├── prisma/
│   │   │   ├── schema.prisma
│   │   │   └── migrations/
│   │   ├── src/
│   │   │   ├── config/          # env, db, redis, logger
│   │   │   ├── modules/
│   │   │   │   ├── auth/        # register, login, refresh rotation, logout
│   │   │   │   ├── venues/      # parametric grid generator
│   │   │   │   ├── events/      # events, showtimes, seat map read
│   │   │   │   ├── bookings/    # hold, confirm, release, sweeper, idempotency
│   │   │   │   ├── payments/    # simulated payment adapter (success/decline/timeout)
│   │   │   │   └── analytics/
│   │   │   ├── realtime/        # Socket.IO server + post-commit emitters
│   │   │   ├── shared/          # errors, Origin/CSRF guard, middleware
│   │   │   └── app.ts & server.ts
│   │   └── tests/               # unit, integration, concurrency
│   └── web/
│       ├── src/
│       │   ├── app/             # router, auth memory store, socket client
│       │   ├── components/      # Stagecraft editorial UI primitives
│       │   ├── features/
│       │   │   ├── discovery/
│       │   │   ├── seat-map/
│       │   │   ├── checkout/
│       │   │   └── organizer/
│       │   └── lib/             # api client (with silent refresh), INR formatters
└── load-tests/
    └── k6-seat-rush.js
```

### 17. Incremental Development Milestones
1. **Milestone 1 — Monorepo and Premium Frontend Foundation:** npm workspaces (`apps/api`, `apps/web`), Tailwind + Stagecraft typography/palette/tokens, editorial shell, mocked discovery & seat-map UI prototypes for early design validation.
2. **Milestone 2 — Database, Authentication and Organizer Core:** PostgreSQL + Prisma schema + raw SQL `CHECK` constraints, Auth (in-memory JWT + rotating `HttpOnly` refresh token hashes + Origin check + `CUSTOMER`-only registration), Venue parametric grid generator, Event & Showtime creation (`show_seats` instantiation).
3. **Milestone 3 — Booking Engine and Concurrency Verification:** `acquireSeatHold`, `confirmBooking`, `releaseHold`, scoped `idempotency_keys`, simulated payment outcomes (`SUCCESS`, `DECLINED`, `AMBIGUOUS_TIMEOUT`), and full Vitest + Supertest concurrency test suite against real Postgres.
4. **Milestone 4 — Redis, Expiry Processing and Real-Time Updates:** Bounded `FOR UPDATE SKIP LOCKED` sweeper, Socket.IO rooms + Redis adapter, post-commit emitters, reconnect reconciliation, Redis rate limiting + documented in-memory fallback.
5. **Milestone 5 — Complete Customer Booking Flow:** Wire Discovery, Event Detail, Interactive SVG Seat Map, Checkout (live `tabular-nums` countdown + timeout retry UX), Ticket Pass, and My Bookings to live APIs.
6. **Milestone 6 — Organizer Monitoring, Analytics and Reliability Tests:** Live Showtime Monitor, Analytics funnel (`₹` revenue, conversion), Playwright two-browser E2E tests, and `k6` contention load test with measured results.
7. **Milestone 7 — Docker, CI/CD, Deployment and Documentation:** Multi-stage Dockerfiles, full `docker-compose.yml` stack, GitHub Actions CI (lint, unit, Postgres concurrency tests, build), and final portfolio documentation.

### 18. Important Technical Decisions & Trade-offs
| Decision | Chosen Approach | Alternative | Trade-off |
| :--- | :--- | :--- | :--- |
| **Architecture** | Modular Monolith | Microservices | Single ACID transaction boundary, zero distributed saga complexity; modules remain cleanly separable later. |
| **Concurrency Control** | Pessimistic Locking (`SELECT ... FOR UPDATE`) | Optimistic Locking (`version`) | Under high contention for popular seats, pessimistic locking queues cleanly instead of failing repeatedly on optimistic retries. Transactions must stay tiny (no external HTTP calls inside). |
| **Lock Hierarchy** | `bookings -> show_seats (id ASC)` | Ad-hoc locking | Eliminates deadlocks; requires hold replacement to overwrite `show_seats` without locking the prior stale booking. |
| **Auth Tokens** | In-memory JWT + `HttpOnly` rotating refresh cookie | `localStorage` JWT | Protects against XSS token exfiltration; requires silent refresh on page reload and `Origin` checks on refresh/logout. |
| **Currency Representation** | Integer `price_minor` + `currency_code` (`INR`) | Floating-point or `price_cents` | Eliminates floating-point rounding bugs and avoids USD-centric naming. |

---

## Part 3: Learning Roadmap by Module

### Module 1: Auth, Sessions & Security (`modules/auth`)
- **Concepts to Learn:** `argon2`/`bcrypt` hashing, JWT access tokens in memory vs `localStorage`, opaque refresh tokens + SHA-256 hash storage, token rotation & reuse detection, `SameSite=Lax` + `Origin` CSRF defense, RBAC vs IDOR.
- **Files & Functions:** `auth.routes.ts`, `auth.service.ts` (`registerCustomer`, `loginUser`, `rotateRefreshSession`, `revokeSession`), `auth.middleware.ts` (`requireAuth`, `requireRole`, `verifyOrigin`).
- **Common Bugs:**
  1. Accepting `role` from `POST /register` body (privilege escalation).
  2. Refresh token reuse not invalidating the token family.
- **How to Reproduce the Bugs:** Send `{ "email": "...", "role": "ORGANIZER" }` to `/register`; or replay an old refresh cookie twice in a test after rotation.
- **How to Debug & Verify the Fix:** Inspect the `users` and `refresh_sessions` tables in `psql` (`SELECT id, role FROM users; SELECT family_id, revoked_at FROM refresh_sessions;`), and write a Supertest integration test asserting `403`/`CUSTOMER` role and family revocation on reuse.
- **Interview Questions:**
  - *Why store refresh tokens as hashes in Postgres and access tokens only in memory?*
  - *How does refresh token rotation with `family_id` detect token theft?*

### Module 2: Venues, Events & Seat Modeling (`modules/venues`, `modules/events`)
- **Concepts to Learn:** Relational normalization, `seats` (physical template) vs `show_seats` (per-showtime inventory), `CHECK` constraints, integer minor currency (`price_minor`).
- **Files & Functions:** `venues.service.ts` (`generateParametricVenueSeats`), `events.service.ts` (`createEventWithShowtimes`, `getShowSeatMap`).
- **Common Bugs:**
  1. Creating a showtime without wrapping `show_seats` bulk insert in a transaction (partial showtime).
  2. Using `float` for prices or forgetting `currency_code`.
- **How to Reproduce the Bugs:** Simulate a DB constraint error mid-way during `show_seats` creation and check if an empty `showtime` row was left behind.
- **How to Debug & Verify the Fix:** Wrap in `prisma.$transaction`, verify rollback in `psql`, and check `\d show_seats` to confirm `CHECK` constraints are active.
- **Interview Questions:**
  - *Why separate `seats` from `show_seats`, and why store `price_minor` as an integer?*

### Module 3: Concurrency, Sweeper & Idempotency (`modules/bookings`)
- **Concepts to Learn:** ACID transactions, `SELECT ... FOR UPDATE` vs `FOR UPDATE SKIP LOCKED`, lock-order deadlocks, `NOW()` in Postgres vs JS `Date`, scoped idempotency keys.
- **Files & Functions:** `bookings.service.ts` (`acquireSeatHold`, `confirmBooking`, `releaseHold`), `hold-sweeper.job.ts` (`expireStaleBookingsBatch`), `idempotency.helper.ts` (`withIdempotency`).
- **Common Bugs:**
  1. Deadlock when User A holds `[ss_02, ss_01]` while User B holds `[ss_01, ss_02]`.
  2. Lock-order cycle if hold acquisition locks an old `bookings` row after locking `show_seats`, while sweeper locks `bookings -> show_seats`.
  3. Sweeper releasing a seat that was already claimed by a newer user.
- **How to Reproduce the Bugs:** Remove `.sort()` on `showSeatIds` and run 20 concurrent overlapping `Promise.all` requests in Vitest; or pause the sweeper mid-batch while a concurrent `POST /holds` claims an expired seat.
- **How to Debug & Verify the Fix:** Query `SELECT * FROM pg_locks` and `pg_stat_activity` during contention tests, check Postgres logs for `deadlock detected`, and verify our concurrency test suite passes 100% with deterministic sorting and `WHERE current_booking_id = booking.id`.
- **Interview Questions:**
  - *Walk through the exact SQL locking sequence for hold acquisition vs. confirmation vs. the expiry sweeper, and explain why no deadlock cycle can form.*
  - *How does `AMBIGUOUS_TIMEOUT` + `Idempotency-Key` prevent double charging on client retry?*

### Module 4: Real-Time & Redis (`realtime/`, `config/redis.ts`)
- **Concepts to Learn:** WebSockets & rooms, Pub/Sub fan-out, post-commit event emission, best-effort delivery + reconnect reconciliation, per-process vs distributed rate limiting.
- **Files & Functions:** `socket.ts` (`initSocketServer`), `seat-events.emitter.ts` (`emitShowSeatsUpdated`), `rate-limiter.ts` (`createRateLimiter`).
- **Common Bugs:**
  1. Emitting `seats:updated` before `prisma.$transaction` commits (phantom updates on rollback).
  2. App crashing when Redis container is stopped.
- **How to Reproduce the Bugs:** Force a transaction rollback after emitting an event, or run `docker compose stop redis` and try holding a seat.
- **How to Debug & Verify the Fix:** Verify the browser seat map stays consistent after a forced rollback, and confirm `POST /holds` still succeeds with `201` (and logs a single fallback warning) when Redis is down.
- **Interview Questions:**
  - *Why must Socket.IO events be emitted only after the Postgres transaction commits, and how do clients handle missed events?*

### Module 5: Editorial Frontend & Interactive Seat Map (`apps/web`)
- **Concepts to Learn:** SVG `viewBox` pan/zoom, `tabular-nums` timers anchored to server `expiresAt`, silent token refresh on app boot, accessible SVG controls.
- **Files & Functions:** `SeatMapCanvas.tsx` (`handleSeatToggle`), `CountdownTimer.tsx` (`computeRemainingMs`), `apiClient.ts` (`fetchWithSilentRefresh`), `useShowSeatsSocket.ts` (`reconcileOnReconnect`).
- **Common Bugs:**
  1. Countdown timer drifting when browser tab is backgrounded.
  2. Double-clicking "Confirm & Pay" generating two different `Idempotency-Key`s.
- **How to Reproduce the Bugs:** Background the checkout tab for 2 minutes and compare UI timer to server `expiresAt`; or throttle network to Slow 3G and double-click Confirm.
- **How to Debug & Verify the Fix:** Generate the `Idempotency-Key` once per checkout attempt (stored in component state until payment method/payload changes), and verify timer computes `new Date(expiresAt).getTime() - Date.now()`.
- **Interview Questions:**
  - *How do you keep an in-memory JWT working seamlessly across page reloads without `localStorage`?*

---

## Part 4: Finalized Decisions (All Confirmed for MVP)

- **Working Name:** Stagecraft
- **Currency:** `INR` (`₹`), stored as integer `price_minor` (paise) + `currency_code`
- **Hold Policy:** Default hold TTL is **300 seconds** (5 minutes); maximum **6 seats** per hold.
- **Cancellation Policy:** **Confirmed bookings cannot be cancelled in the MVP** (`BOOKED` / `CONFIRMED` is terminal). **Pending holds can be released** by the user (`CANCELLED`) or **expire** (`EXPIRED`), returning seats to `AVAILABLE`.
- **Accessibility Modeling:** Accessibility (`is_accessible`) is an **independent boolean seat property**, not an inventory status.
- **Auth & Same-Site Cookies:** Short-lived JWT access token in memory + opaque rotating refresh token in `HttpOnly`, `Secure`, `SameSite=Lax` cookie (hash-only in Postgres) + `Origin`/CSRF checks. Frontend and API must be deployed **same-site** (or proxied under the same origin) for refresh cookies.
- **Organizer Provisioning:** Seeded via `prisma/seed.ts` using **environment-provided credentials**; never hardcode passwords.
- **Idempotency & Read Semantics:** Idempotency keys (`HOLD_CREATE`, `BOOKING_CONFIRM`) are **claimed atomically** (`ON CONFLICT DO NOTHING`), never via check-then-insert. `GET /seats` derives effective availability using PostgreSQL `NOW()` **without mutating rows**.
- **Real-Time Delivery:** Socket.IO events are emitted **only after** successful database commit (best-effort, with reconnect reconciliation).
- **Venue Builder & Monorepo:** Parametric section/row/seat grid generator with visual preview (CSV/JSON deferred); `npm workspaces` (`apps/api`, `apps/web`), Modular Monolith.
