# Milestone 2A Learning Notes — PostgreSQL, Prisma 7 & Backend Foundation

This guide explains every database and backend concept introduced in Milestone 2A using Stagecraft's actual schema and code.

---

## 1. What PostgreSQL Is
**PostgreSQL** is an open-source, ACID-compliant relational database management system. In Stagecraft, PostgreSQL is the **single source of truth** for who owns which seat, when a hold expires, and whether a booking is confirmed. Unlike in-memory stores or caches, PostgreSQL persists data safely to disk and supports row-level locking (`SELECT ... FOR UPDATE`) to prevent two customers from booking the same seat at the exact same millisecond.

## 2. What a Relational Database Is
A relational database organizes data into **tables** (relations) with strict **columns**, **data types**, **constraints** (`UNIQUE`, `CHECK`, `NOT NULL`), and **relationships** between tables. Instead of duplicating venue or user details on every ticket, Stagecraft stores `users`, `venues`, `seats`, `events`, `showtimes`, `show_seats`, `bookings`, and `booking_items` in normalized tables linked by keys.

## 3. Primary Keys and Foreign Keys
- **Primary Key (`PK`):** A column (or set of columns) that uniquely identifies every row in a table. Stagecraft uses UUIDs (`@id @default(uuid()) @db.Uuid`) so IDs are globally unique and non-guessable.
  - *Example:* `bookings.id` uniquely identifies a single reservation.
- **Foreign Key (`FK`):** A column that references the primary key of another table, enforcing **referential integrity** (PostgreSQL rejects inserting a `Booking` for a `user_id` or `showtime_id` that does not exist).
  - *Example:* `show_seats.showtime_id` references `showtimes.id`.

## 4. One-to-One, One-to-Many, and Many-to-Many Relationships
- **One-to-Many (`1:N`):** One `Venue` has many `Seat` rows; one `Event` has many `Showtime` rows; one `User` has many `Booking` rows.
- **Many-to-Many (`M:N` via a Join Table):** A `Booking` can include multiple `ShowSeat`s, and over time (if a hold expires or is released) the same `ShowSeat` can appear in multiple historical `Booking`s (`EXPIRED`, `CANCELLED`, and finally `CONFIRMED`). The `booking_items` table is the join table connecting `bookings` and `show_seats`, with `UNIQUE (booking_id, show_seat_id)` preventing the same seat from appearing twice in one booking.
- **Authoritative Current Pointer (`0..1`):** Separately from historical `booking_items`, `show_seats.current_booking_id` points to at most **one** active booking (`PENDING_HOLD` or `CONFIRMED`) holding or owning that seat right now.

## 5. What an ORM Does
An **ORM (Object-Relational Mapper)** like Prisma maps database tables and rows to strongly typed TypeScript objects and methods (`prisma.user.create(...)`, `prisma.event.findUnique(...)`). It prevents common typos, catches type mismatches at compile time, and parameterizes queries to guard against SQL injection—while still allowing raw SQL (`prisma.$queryRaw`) when we need PostgreSQL-specific features like `SELECT ... FOR UPDATE`.

## 6. What `schema.prisma` Represents
`apps/api/prisma/schema.prisma` is the **declarative blueprint** of Stagecraft's PostgreSQL tables, enums (`UserRole`, `ShowSeatStatus`, `BookingStatus`, etc.), relations, unique constraints, and indexes. Prisma reads this file to:
1. Generate SQL migration files (`prisma migrate dev`).
2. Generate the type-safe `PrismaClient` into `apps/api/src/generated/prisma`.

## 7. What a Migration Is
A **migration** is a versioned, timestamped `.sql` file stored in `apps/api/prisma/migrations/` (our initial migration is `init_stagecraft`). Every schema change becomes an explicit SQL history step (`CREATE TABLE`, `ALTER TABLE ADD CONSTRAINT`), so every developer and production environment applies the exact same database structure. Unlike `db push` (which mutates a dev DB without recording history), migrations are reproducible, reviewable, and let us add custom SQL `CHECK` constraints that Prisma schema syntax alone cannot express.

## 8. What a Database Transaction Is
A **transaction** groups multiple SQL statements into one atomic unit (`BEGIN` ... `COMMIT` / `ROLLBACK`): either **all** statements succeed together, or **none** of them take effect. For example, when acquiring a seat hold in Milestone 3, creating the `bookings` row, inserting `booking_items`, and updating `show_seats` to `HELD` will all happen inside one transaction—so a crash mid-way never leaves a seat `HELD` without a `Booking` record.

## 9. Why `Seat` and `ShowSeat` Are Separate
- **`Seat`** represents the **physical chair** in a `Venue` (Section A, Row B, Seat 4, coordinates `x`, `y`, `isAccessible`). It is created once when the venue is built.
- **`ShowSeat`** represents that chair's **inventory and pricing for one specific `Showtime`** (`priceMinor`, `status = AVAILABLE | HELD | BOOKED`, `currentBookingId`, `holdExpiresAt`).
- Separating them allows a venue like Mumbai's Royal Opera House to host 50 different showtimes without duplicating physical seat coordinates or letting a booking for Friday's show affect Saturday's availability.

## 10. Why We Use Integer Paise (`priceMinor`) Instead of Floats
Floating-point numbers (`0.1 + 0.2 === 0.30000000000000004`) cause subtle rounding errors in financial math. Storing prices as **integers in minor units** (paise, where `150000` = `₹1,500.00`) alongside `currencyCode = "INR"` guarantees exact integer arithmetic in both PostgreSQL (`CHECK (price_minor >= 0)`) and TypeScript.

## 11. What the Prisma PostgreSQL Driver Adapter (`@prisma/adapter-pg`) Does
In Prisma 7, database queries run through an explicit JavaScript driver adapter rather than a hidden internal engine binary for connections:
- `pg.Pool` manages a pool of TCP connections to PostgreSQL.
- `new PrismaPg(pool)` bridges `pg` with `new PrismaClient({ adapter })` in `apps/api/src/config/prisma.ts`.
- This gives us direct control over connection pooling, timeouts, and clean shutdown (`pool.end()`).

## 12. How the Health Endpoint Verifies Database Connectivity
- `GET /api/health` confirms the Express HTTP process is alive.
- `GET /api/health/db` runs `SELECT 1 AS ok, NOW() AS db_time` against PostgreSQL via `prisma.$queryRaw`. If PostgreSQL is down or unreachable, it catches the error and returns `503 Service Unavailable` (`database: "unreachable"`), rather than lying with a hardcoded `200 OK`.
