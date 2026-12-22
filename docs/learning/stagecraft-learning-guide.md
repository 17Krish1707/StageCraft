# Stagecraft Learning Guide — Concepts, Architecture & Debugging

This guide consolidates the core engineering concepts behind **Stagecraft**, organized by technology and architectural responsibility.

---

## 1. Monorepo & Tooling (npm Workspaces + Vite)

### How npm Workspaces Work
The root `package.json` defines `"workspaces": ["apps/api", "apps/web"]`:
- All workspace dependencies are hoisted and locked together in one root `package-lock.json`.
- Root scripts delegate cleanly to workspaces (e.g., `npm run dev:web`, `npm run dev:api`, `npm run typecheck`, `npm run lint`, `npm run build`).

### How Vite Starts & Proxies the React App
- `npm run dev:web` launches Vite inside `apps/web`, reading `apps/web/vite.config.ts` (`@vitejs/plugin-react` + `@tailwindcss/vite`).
- `apps/web/index.html` loads `/src/main.tsx`, which mounts `<App />` (`RouterProvider`) into `<div id="root">`.
- **Vite `/api` Proxy:** `server.proxy['/api']` forwards `/api/*` requests from `http://localhost:5173` to `http://localhost:4000`, keeping browser requests single-origin in development (avoiding CORS preflights and allowing `SameSite=Lax` cookies).

---

## 2. Frontend Architecture, Design System & SVG Seat Map

### Tailwind CSS v4 & Design Tokens
- `apps/web/src/styles/index.css` imports Tailwind via `@import "tailwindcss";` and defines `@theme` variables alongside CSS custom properties in `tokens.css` (`--sc-bg-canvas: #FAF8F5`, `--sc-ink-primary: #141413`, `--sc-accent: #D9381E`, seat state tokens, and `@media (prefers-reduced-motion: reduce)`).

### Reusable `fetch` Client & `AbortController`
- `apps/web/src/lib/api.ts` wraps `fetch()` in `apiFetch<T>()`, parses JSON responses, and throws `ApiClientError(status, code, message)` matching Express's `{ error, message }` contract.
- React `useEffect` hooks in `DiscoveryPage.tsx`, `EventDetailPage.tsx`, and `SeatMapPage.tsx` pass an `AbortController` signal and return `() => controller.abort()`. `isAbortError(err)` ignores cancelled requests so fast typing or filter switching never flashes stale errors or overwrites newer results.
- **Graceful Incomplete-Data Handling:** Missing optional DB fields (`imageUrl`, etc.) fall back cleanly in `EditorialImage.tsx`; `null` prices display `"Pricing TBA"`; zero upcoming showtimes display `"Showtimes TBA"` / disable seat-map navigation.

### Architectural SVG Seat Map (UI Prototype)
- `SeatMapCanvas.tsx` renders an interactive `<svg viewBox="0 0 720 560">` with `role="group"` and child `role="button"` seats using **roving `tabIndex`** (`0` on the active seat, `-1` on others) and spatial arrow-key navigation (`ArrowLeft`, `ArrowRight`, `ArrowUp`, `ArrowDown`) across aisles and sections.
- `isAccessible` is an independent boolean property rendered as a blue `A` badge regardless of `AVAILABLE` / `HELD_BY_OTHERS` / `BOOKED` status; `HELD_BY_OTHERS` uses a diagonal `<pattern>` hatch for colorblind safety.
- `SeatMapPage.tsx` loads real event/showtime header metadata from `GET /api/events/:slug` while keeping the SVG floorplan explicitly labeled as a UI prototype (`features/seat-map/prototype/mockSeatLayout.ts`) until Milestone 3 connects live `ShowSeat` inventory.

---

## 3. Express, Zod Validation & REST APIs

### Express Middleware Pipeline
In `apps/api/src/app.ts`, requests flow sequentially through:
1. `helmet()` (security headers)
2. `cors({ origin, credentials: true })` (strict `CORS_ORIGIN` allowlist)
3. `cookieParser()` & `express.json()`
4. Feature routers (`/api/health`, `/api/auth`, `/api/events`, `/api/organizer`, `/api/admin`)
5. `notFoundHandler` (`404`) and `errorHandler` (formats `AppError` into `{ error, message }` without leaking internals).

### Request Validation & DTO Mapping
- **Zod** (`auth.schema.ts`, `events.schema.ts`, `venues.schema.ts`) validates and normalizes inputs (`email.trim().toLowerCase()`, integer `page`/`limit` bounds, UUID route params) before any database query runs.
- **Explicit Public DTOs:** Routes never return raw Prisma models directly. `events.service.ts` maps selected fields into `PublicEventDto` (ISO 8601 dates, integer `priceMinor` paise in `INR`), ensuring `organizerId`, `passwordHash`, and `layoutMetadata` are never exposed.
- **Avoiding N+1 Queries:** `listPublishedEvents()` fetches paginated events + venues + upcoming showtimes (`status IN ('SCHEDULED', 'ON_SALE') AND startsAt > now`), then aggregates `minPriceMinor`/`maxPriceMinor` across all returned `showtimeId`s in **one** batched `prisma.showSeat.groupBy()` query.

---

## 4. PostgreSQL & Prisma 7

### Relational Modeling & Key Separation
- **UUID Primary Keys & Foreign Keys:** All 11 tables in `apps/api/prisma/schema.prisma` use `@db.Uuid` primary keys and explicit foreign keys (`onDelete: Cascade` or `Restrict`).
- **Why `Seat` and `ShowSeat` Are Separate:** `Seat` models the physical chair in a `Venue` (section, row, seat number, `x`, `y`, `isAccessible`). `ShowSeat` models per-showtime inventory (`priceMinor`, `currencyCode: 'INR'`, `status: AVAILABLE | HELD | BOOKED`, `currentBookingId`, `holdExpiresAt`). One venue can host many showtimes without duplicating physical coordinates.
- **Integer Paise (`priceMinor`):** Prices are stored as integers in paise (`150000` = `₹1,500.00`) to eliminate floating-point rounding bugs.
- **Migrations & SQL `CHECK` Constraints:** Initial migration `20261219080101_init_stagecraft` adds raw SQL `CHECK` constraints (`price_minor >= 0`, `total_minor >= 0`, `hold_duration_seconds > 0`, and `show_seats_state_consistency`).
- **Prisma 7 Driver Adapter:** `apps/api/src/config/prisma.ts` connects `pg.Pool` → `new PrismaPg(pool)` → `new PrismaClient({ adapter })`.

---

## 5. Authentication, Sessions & RBAC

### Password Hashing & Customer-Locked Registration
- `hashPassword()` in `auth.service.ts` uses **Argon2id** (`argon2.hash(password, { type: argon2.argon2id })`).
- `POST /api/auth/register` validates `name`, `email`, `password` and hardcodes `role: 'CUSTOMER'` (ignoring any client-supplied `role`), catches `P2002` duplicate emails (`409`), and immediately issues an access token + refresh cookie.
- `POST /api/auth/login` verifies via `argon2.verify()` and returns a generic `401 INVALID_CREDENTIALS` on either unknown email or wrong password.

### Short-Lived JWT Access Tokens + Rotating `HttpOnly` Refresh Cookies
- **Access Token (`15m` HS256 JWT):** Held **only in memory** on the frontend (never `localStorage`), carrying only `{ sub, role }`, verified by `requireAuth` (`Authorization: Bearer <token>`).
- **Refresh Token (Opaque 48-byte random value, `7d`):** Stored in an `HttpOnly`, `SameSite=Lax`, `Secure` (in prod), `Path=/api/auth` cookie. PostgreSQL `refresh_sessions` stores **only** the SHA-256 `token_hash` and `family_id`.
- **Atomic Rotation & Reuse Detection (`refresh-session.service.ts`):**
  - `POST /api/auth/refresh` locks the session row via `SELECT ... FOR UPDATE`, rotates to a new token in the same `family_id`, and sets `revoked_at = NOW(), replaced_by_id = new.id`.
  - If an already-consumed token (`replaced_by_id IS NOT NULL`) is replayed (or races concurrently), the entire `family_id` is revoked and committed **before** throwing `401 REFRESH_TOKEN_REUSED`. Unrelated device families remain active.
  - `POST /api/auth/logout` also locks `FOR UPDATE` and revokes the entire `family_id` so a concurrent `/refresh` cannot leave an active successor behind.
- **CSRF / Origin Protection (`origin.middleware.ts`):** Cookie-mutating auth routes validate `Origin` (and fallback `Referer` in dev/test; required in prod) against `CORS_ORIGIN`, rejecting untrusted origins with `403 UNTRUSTED_ORIGIN`.
- **Same-Site Production Note:** `SameSite=Lax` allows different origins that share the same registrable site (e.g., `app.stagecraft.com` and `api.stagecraft.com`) when paired with `CORS_ORIGIN`, `credentials: 'include'`, and `HTTPS` (`Secure`).

### RBAC & Controlled Organizer Provisioning
- `requireRole(...allowedRoles)` queries `users.role` in PostgreSQL (never trusting a stale 15m JWT `role` claim or request body/headers), returning `401` if unauthenticated/deleted and `403` if insufficient.
- `/api/organizer/*` requires `ORGANIZER | ADMIN` and enforces `resource.organizerId === req.auth.userId` for organizers (`ADMIN` can manage any resource, and creates new resources under its own `userId`).
- `provisionOrganizerAccount()` (`npm run provision:organizer`) reads `ORGANIZER_SEED_*` env vars, hashes with Argon2id, is idempotent on reruns (never overwrites existing passwords, handles `P2002` races cleanly), and refuses to promote `CUSTOMER`/`ADMIN` accounts (`409 ROLE_CONFLICT`).

---

## 6. Transactions, Atomicity & Publishing Readiness

- **Seat Generation (`generateVenueSeats`):** Validates unique section names per venue, unique row labels per section (allowing repeats across sections), and section-scoped `accessibleSeats`, then bulk-inserts all `seats` inside `prisma.$transaction`.
- **Showtime Inventory (`createShowtimeWithInventory`):** Creates `Showtime` (fixed `300s` hold duration) and all `ShowSeat` rows in one `prisma.$transaction`. Missing/unknown section prices (`MISSING_SECTION_PRICE` / `UNKNOWN_SECTION_PRICE`) roll back the entire transaction—leaving zero orphan showtimes.
- **Publishing Readiness (`publishOrganizerEvent`):** Locks the `events` row `FOR UPDATE`, verifies exact set equality between `seats` in `event.venueId` and `show_seats` for at least one upcoming eligible showtime (`total_show_seats === venueSeatCount && matching_venue_seats === venueSeatCount`), and transitions `DRAFT -> PUBLISHED` (idempotent `200` if already `PUBLISHED`; `409` if `ARCHIVED`).

---

## 7. Debugging Quick Reference
- **HTTP Statuses:** `400` Zod/validation error, `401` missing/expired/reused auth, `403` wrong role/ownership/untrusted origin, `404` missing or unpublished resource, `409` duplicate email/slug/role conflict/invalid state transition.
- **Browser DevTools Network Tab:** Check request URL/query params (`city`, `category`, `q`, `page`), response status, and JSON body `{ error, message }`.
- **Inspecting PostgreSQL (`psql`):**
  ```bash
  docker compose exec -T postgres psql -U stagecraft -d stagecraft -c "SELECT id, slug, status FROM events;"
  ```
