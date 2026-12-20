# Milestone 2C2 Learning Notes — Organizer Publishing APIs

This guide explains how Stagecraft's organizer publishing pipeline turns a venue and parametric seat layout into a live, bookable showtime in PostgreSQL.

---

## 1. End-to-End Publishing Pipeline
1. **Create Venue (`POST /api/organizer/venues`):** Creates a `venues` row owned by `req.auth.userId`.
2. **Generate Physical Seats (`POST /api/organizer/venues/:venueId/seats`):** Generates deterministic `(x, y)` SVG coordinates for every section/row/seat and inserts all `seats` atomically inside `prisma.$transaction`.
3. **Create Draft Event (`POST /api/organizer/events`):** Creates an `events` row with `status = 'DRAFT'` so it remains hidden from public discovery (`GET /api/events`) until ready.
4. **Create Showtime + `ShowSeat` Inventory (`POST /api/organizer/events/:eventId/showtimes`):** Inside one `prisma.$transaction`, creates the `showtimes` row (with fixed `holdDurationSeconds = 300`) and bulk-inserts one `show_seats` row (`status = 'AVAILABLE'`, `currencyCode = 'INR'`) per physical `Seat` in the venue.
5. **Publish Event (`PATCH /api/organizer/events/:eventId/publish`):** Locks the `events` row `FOR UPDATE`, verifies at least one upcoming eligible showtime has complete `ShowSeat` inventory (`showSeats === venueSeatCount`), and transitions `DRAFT -> PUBLISHED` (idempotent if already `PUBLISHED`; `409` if `ARCHIVED`).

## 2. Ownership Enforcement & Admin Policy
- Every route under `/api/organizer` passes through `requireAuth` + `requireRole('ORGANIZER', 'ADMIN')`.
- `organizerId` is **never** accepted from `req.body`—it always comes from `req.auth.userId`.
- `ORGANIZER` users can only mutate venues/events where `resource.organizerId === req.auth.userId` (`403 FORBIDDEN` otherwise).
- `ADMIN` users can manage any organizer's resources, and when an `ADMIN` creates a venue or event, `organizerId` is assigned to that admin's `userId`.

## 3. Why Transactions Are Critical Here
- **Seat Generation (`generateVenueSeats`):** Checks that the venue has `0` existing seats and inserts all sections with `tx.seat.createMany` atomically.
- **Showtime Inventory (`createShowtimeWithInventory`):** If any section in the venue is missing from `sectionPrices`, throwing `AppError(400, 'MISSING_SECTION_PRICE', ...)` inside `prisma.$transaction` automatically **rolls back** the `Showtime` insert—guaranteeing zero orphan showtimes and zero partial seat inventories.
- **Publishing (`publishOrganizerEvent`):** Uses `SELECT ... FROM events WHERE id = $1::uuid FOR UPDATE` so concurrent publish requests serialize cleanly and readiness checks see a consistent snapshot.

## 4. Layout Invariants & Accessible Seats
- Section names are unique per venue (case-insensitive check).
- Row labels are unique within a section, and **may repeat** across different sections (e.g., Row `A` in Orchestra and Row `A` in Balcony).
- Because row labels can repeat across sections, `accessibleSeats` are nested inside each section (`{ rowLabel, seatNumber }`), making every reference unambiguous.

## 5. Files Created & Modified
- [venues.schema.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/venues/venues.schema.ts) & [venues.service.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/venues/venues.service.ts)
- [events-organizer.schema.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/events/events-organizer.schema.ts) & [events-organizer.service.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/events/events-organizer.service.ts)
- [organizer.routes.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/organizer/organizer.routes.ts)
- [organizer-publishing.test.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/tests/organizer-publishing.test.ts)
