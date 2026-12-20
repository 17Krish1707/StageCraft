# Milestone 2C1 Learning Notes — Public Event Discovery API

This guide explains how Stagecraft's public event discovery and detail endpoints work, from Express routing to Prisma queries and PostgreSQL.

---

## 1. What REST APIs & HTTP `GET` Mean
A **REST API** exposes resources (like `/api/events`) over standard HTTP methods. **`GET`** is a safe, read-only method used to fetch data without modifying the database. Because Stagecraft is public-first, `GET /api/events` and `GET /api/events/:slug` require **no** `Authorization` header.

## 2. Route Parameters vs. Query Parameters
- **Query Parameters (`req.query`):** Optional key-value filters after `?` in the URL—used on `GET /api/events?page=1&limit=12&city=Mumbai&category=Theater` and validated by `listEventsQuerySchema` in [events.schema.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/events/events.schema.ts).
- **Route Parameters (`req.params`):** Part of the URL path itself—used on `GET /api/events/:slug` to identify a single event by its unique `slug`, validated and normalized (`.trim().toLowerCase()`) by `eventSlugParamSchema`.

## 3. How Prisma Retrieves Relations & Avoids N+1 Queries
In [events.service.ts](file:///c:/Users/Krish/Desktop/projects/project2/apps/api/src/modules/events/events.service.ts):
1. `publicEventSelect` explicitly selects only safe public columns on `Event`, its `venue` (`id`, `name`, `city`, `address`), and its `showtimes` (`status IN ['SCHEDULED', 'ON_SALE']`, ordered by `startsAt ASC`).
2. To compute `minPriceMinor` and `maxPriceMinor` for each showtime without running 1 query per showtime (the **N+1 problem**), `fetchShowtimePriceSummaries(showtimeIds)` executes **one** batched `prisma.showSeat.groupBy({ by: ['showtimeId', 'currencyCode'], _min: { priceMinor: true }, _max: { priceMinor: true } })`.

## 4. What Pagination Means & Why We Need It
If Stagecraft grows to 5,000 events, returning all 5,000 rows in one JSON payload would be slow and memory-heavy. Pagination slices results using `skip = (page - 1) * limit` and `take = limit` (capped at `50`), returning `{ events, pagination: { page, limit, total, totalPages } }`.

## 5. Why We Map Prisma Records into Explicit Public DTOs
We never return raw Prisma model objects directly from routes:
- Mapping via `mapEventToPublicDto()` guarantees internal fields (`organizerId`, `venue.layoutMetadata`, `passwordHash`) can **never** leak accidentally.
- Dates are serialized consistently as **ISO 8601 strings** (`toISOString()`).
- Prices stay in integer paise (`minPriceMinor`, `maxPriceMinor`, `currencyCode: 'INR'`), avoiding floating-point rounding bugs.

## 6. Tracing `GET /api/events/tansen-in-blue` End-to-End
1. **Express (`app.ts` → `events.routes.ts`):** Matches `/api/events/:slug`, runs `eventSlugParamSchema.safeParse(req.params)`.
2. **Service (`events.service.ts` → `getPublishedEventBySlug`):** Calls `prisma.event.findFirst({ where: { slug, status: 'PUBLISHED' }, select: publicEventSelect })`.
3. **PostgreSQL:** Executes parameterized `SELECT` on `events`, `venues`, and `showtimes`. If no `PUBLISHED` event matches, `AppError(404, 'EVENT_NOT_FOUND', 'Event not found.')` is thrown and formatted by `errorHandler`.
4. **Price Aggregation & Response:** `fetchShowtimePriceSummaries()` runs `GROUP BY` on `show_seats`, `mapEventToPublicDto()` builds `{ event }`, and Express sends `200 OK` JSON.

## 7. Testing & Debugging
- **Test in browser or PowerShell:**
  ```powershell
  Invoke-RestMethod "http://localhost:4000/api/events?page=1&limit=12"
  ```
- **Run integration tests:** `npm test --workspace=@stagecraft/api`
- **Debug a missing event (`404 EVENT_NOT_FOUND`):** Inspect PostgreSQL directly:
  ```sql
  SELECT id, slug, status FROM events;
  ```
  If `status` is `DRAFT` or `ARCHIVED`, the public API intentionally hides it and returns `404`.


## 8. Upcoming Showtimes & Frontend Contract Compatibility
- **Upcoming Showtime Policy:** Both `GET /api/events` and `GET /api/events/:slug` use `buildPublicEventSelect(now)` to return only showtimes with `status IN ('SCHEDULED', 'ON_SALE')` **and** `startsAt > now`. Past showtimes are excluded even if an organizer has not yet marked them `CLOSED`.
- **PostgreSQL vs. Milestone 1 Frontend Mock Types (`apps/web/src/data/types.ts`):**
  - **Available from PostgreSQL:** `id`, `slug`, `title`, `category`, `description`, `createdAt`, `venue.{id, name, city, address}`, `showtimes[].{id, startsAt, status, holdDurationSeconds, minPriceMinor, maxPriceMinor, currencyCode}`.
  - **Absent from PostgreSQL:** `subtitle`, `editorialNote`, `durationMinutes`, `language`, `ageAdvisory`, `imageUrl`, `fallbackTone`, `featured`, `venue.capacityLabel`, `showtime.hallLabel`, `showtime.availableCount`.
  - **Integration Rule:** When wiring the frontend in Milestone 5, UI components must treat those editorial/mock-only fields as optional (or remove mock-only assumptions) rather than fabricating values in the backend.
