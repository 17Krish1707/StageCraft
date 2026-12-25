import { prisma } from '../../config/prisma.js';
import type { UserRole } from '../../generated/prisma/client.js';
import { AppError } from '../../shared/errors.js';
import type {
  BookingStatusDto,
  EffectiveSeatStatusDto,
  OrganizerAnalyticsResponseDto,
  OrganizerEventStatus,
  PaymentTransactionStatusDto,
  ShowtimeMonitorResponseDto,
  ShowtimeStatusDto,
} from './organizer.schema.js';

interface AuthActor {
  userId: string;
  role: UserRole;
}

interface MonitorShowtimeHeaderRow {
  showtime_id: string;
  starts_at: Date;
  hold_duration_seconds: number;
  showtime_status: ShowtimeStatusDto;
  event_id: string;
  event_organizer_id: string;
  event_slug: string;
  event_title: string;
  event_category: string;
  event_status: OrganizerEventStatus;
  venue_name: string;
  venue_city: string;
}

interface MonitorSeatRow {
  show_seat_id: string;
  seat_id: string;
  section: string;
  row_label: string;
  seat_number: string;
  x: number;
  y: number;
  is_accessible: boolean;
  price_minor: number;
  currency_code: string;
  effective_status: EffectiveSeatStatusDto;
}

interface MonitorRevenueRow {
  confirmed_bookings: number;
  confirmed_revenue_minor: number;
}

interface MonitorBookingRow {
  id: string;
  status: BookingStatusDto;
  item_count: number;
  total_minor: number;
  currency_code: string;
  latest_payment_status: PaymentTransactionStatusDto | null;
  created_at: Date;
  confirmed_at: Date | null;
  expires_at: Date;
}

interface AnalyticsTotalsRow {
  total_bookings: number;
  confirmed_bookings: number;
  pending_hold_bookings: number;
  expired_bookings: number;
  cancelled_bookings: number;
  confirmed_revenue_minor: number;
}

interface PaymentTxAggRow {
  captured_count: number;
  authorized_count: number;
  failed_count: number;
}

interface EventPerformanceRow {
  event_id: string;
  slug: string;
  title: string;
  status: OrganizerEventStatus;
  venue_name: string;
  venue_city: string;
  showtime_count: number;
  total_seats: number;
  booked_seats: number;
  confirmed_bookings: number;
  confirmed_revenue_minor: number;
}

interface DailySeriesRow {
  date_key: string;
  confirmed_bookings: number;
  confirmed_revenue_minor: number;
}

const MAX_MONITOR_RECENT_BOOKINGS = 25;

function roundPercent(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    return 0;
  }
  return Math.round((numerator / denominator) * 10000) / 100;
}

function assertEventOwnership(organizerId: string, actor: AuthActor): void {
  if (actor.role !== 'ADMIN' && organizerId !== actor.userId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to access this resource.');
  }
}

/**
 * Read-only live showtime monitor projection for organizers and admins.
 * Derives effective HELD vs AVAILABLE seat states using PostgreSQL NOW()
 * without mutating rows or exposing customer PII.
 */
export async function getShowtimeMonitor(
  showId: string,
  actor: AuthActor,
): Promise<ShowtimeMonitorResponseDto> {
  const headerRows = await prisma.$queryRaw<MonitorShowtimeHeaderRow[]>`
    SELECT
      st.id AS showtime_id,
      st.starts_at,
      st.hold_duration_seconds,
      st.status::text AS showtime_status,
      e.id AS event_id,
      e.organizer_id AS event_organizer_id,
      e.slug AS event_slug,
      e.title AS event_title,
      e.category AS event_category,
      e.status::text AS event_status,
      v.name AS venue_name,
      v.city AS venue_city
    FROM showtimes st
    INNER JOIN events e ON e.id = st.event_id
    INNER JOIN venues v ON v.id = e.venue_id
    WHERE st.id = ${showId}::uuid
    LIMIT 1
  `;

  const header = headerRows[0];
  if (!header) {
    throw new AppError(404, 'SHOWTIME_NOT_FOUND', 'Showtime not found.');
  }

  assertEventOwnership(header.event_organizer_id, actor);

  const [seatRows, revenueRows, bookingRows] = await Promise.all([
    prisma.$queryRaw<MonitorSeatRow[]>`
      SELECT
        ss.id AS show_seat_id,
        s.id AS seat_id,
        s.section,
        s.row_label,
        s.seat_number,
        s.x,
        s.y,
        s.is_accessible,
        ss.price_minor,
        ss.currency_code,
        CASE
          WHEN ss.status = 'HELD' AND ss.hold_expires_at <= NOW() THEN 'AVAILABLE'
          ELSE ss.status::text
        END AS effective_status
      FROM show_seats ss
      INNER JOIN seats s ON s.id = ss.seat_id
      WHERE ss.showtime_id = ${showId}::uuid
      ORDER BY s.y ASC, s.x ASC, s.section ASC, s.row_label ASC, s.seat_number ASC
    `,
    prisma.$queryRaw<MonitorRevenueRow[]>`
      SELECT
        COUNT(*)::int AS confirmed_bookings,
        COALESCE(SUM(total_minor), 0)::bigint::int AS confirmed_revenue_minor
      FROM bookings
      WHERE showtime_id = ${showId}::uuid
        AND status = 'CONFIRMED'
    `,
    prisma.$queryRaw<MonitorBookingRow[]>`
      SELECT
        b.id,
        b.status::text AS status,
        (
          SELECT COUNT(*)::int
          FROM booking_items bi
          WHERE bi.booking_id = b.id
        ) AS item_count,
        b.total_minor,
        b.currency_code,
        (
          SELECT pt.status::text
          FROM payment_transactions pt
          INNER JOIN payment_attempts pa ON pa.id = pt.payment_attempt_id
          WHERE pa.booking_id = b.id
          ORDER BY pt.created_at DESC, pt.id DESC
          LIMIT 1
        ) AS latest_payment_status,
        b.created_at,
        b.confirmed_at,
        b.expires_at
      FROM bookings b
      WHERE b.showtime_id = ${showId}::uuid
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT ${MAX_MONITOR_RECENT_BOOKINGS}
    `,
  ]);

  let availableSeats = 0;
  let heldSeats = 0;
  let bookedSeats = 0;

  for (const row of seatRows) {
    if (row.effective_status === 'AVAILABLE') {
      availableSeats += 1;
    } else if (row.effective_status === 'HELD') {
      heldSeats += 1;
    } else if (row.effective_status === 'BOOKED') {
      bookedSeats += 1;
    }
  }

  const totalSeats = seatRows.length;
  const revenue = revenueRows[0] ?? {
    confirmed_bookings: 0,
    confirmed_revenue_minor: 0,
  };

  return {
    showtime: {
      id: header.showtime_id,
      startsAt: header.starts_at.toISOString(),
      holdDurationSeconds: header.hold_duration_seconds,
      status: header.showtime_status,
      event: {
        id: header.event_id,
        slug: header.event_slug,
        title: header.event_title,
        category: header.event_category,
        status: header.event_status,
        venueName: header.venue_name,
        venueCity: header.venue_city,
      },
    },
    summary: {
      totalSeats,
      availableSeats,
      heldSeats,
      bookedSeats,
      fillRatePercent: roundPercent(bookedSeats, totalSeats),
      confirmedBookings: Number(revenue.confirmed_bookings),
      confirmedRevenueMinor: Number(revenue.confirmed_revenue_minor),
      currencyCode: 'INR',
    },
    seats: seatRows.map((row) => ({
      showSeatId: row.show_seat_id,
      seatId: row.seat_id,
      section: row.section,
      rowLabel: row.row_label,
      seatNumber: row.seat_number,
      x: row.x,
      y: row.y,
      isAccessible: row.is_accessible,
      priceMinor: row.price_minor,
      currencyCode: row.currency_code,
      status: row.effective_status,
    })),
    recentBookings: bookingRows.map((row) => ({
      id: row.id,
      status: row.status,
      itemCount: Number(row.item_count),
      totalMinor: row.total_minor,
      currencyCode: row.currency_code,
      latestPaymentStatus: row.latest_payment_status,
      createdAt: row.created_at.toISOString(),
      confirmedAt: row.confirmed_at ? row.confirmed_at.toISOString() : null,
      expiresAt: row.status === 'PENDING_HOLD' ? row.expires_at.toISOString() : null,
    })),
  };
}

/**
 * Read-only organizer analytics computed purely from PostgreSQL aggregations.
 * Revenue strictly sums `bookings.total_minor` where `status = 'CONFIRMED'`.
 */
export async function getOrganizerAnalytics(
  actor: AuthActor,
  eventId?: string,
): Promise<OrganizerAnalyticsResponseDto> {
  if (eventId) {
    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { id: true, organizerId: true },
    });

    if (!event) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found.');
    }

    assertEventOwnership(event.organizerId, actor);
  }

  const isAdmin = actor.role === 'ADMIN';
  const organizerFilterId = actor.userId;
  const scopedEventId = eventId ?? null;

  const [totalsRows, paymentTxRows, eventPerfRows, dailyRows] = await Promise.all([
    prisma.$queryRaw<AnalyticsTotalsRow[]>`
      SELECT
        COUNT(b.id)::int AS total_bookings,
        COUNT(b.id) FILTER (WHERE b.status = 'CONFIRMED')::int AS confirmed_bookings,
        COUNT(b.id) FILTER (WHERE b.status = 'PENDING_HOLD')::int AS pending_hold_bookings,
        COUNT(b.id) FILTER (WHERE b.status = 'EXPIRED')::int AS expired_bookings,
        COUNT(b.id) FILTER (WHERE b.status = 'CANCELLED')::int AS cancelled_bookings,
        COALESCE(SUM(b.total_minor) FILTER (WHERE b.status = 'CONFIRMED'), 0)::bigint::int AS confirmed_revenue_minor
      FROM bookings b
      INNER JOIN showtimes st ON st.id = b.showtime_id
      INNER JOIN events e ON e.id = st.event_id
      WHERE (${isAdmin}::boolean OR e.organizer_id = ${organizerFilterId}::uuid)
        AND (${scopedEventId}::uuid IS NULL OR e.id = ${scopedEventId}::uuid)
    `,
    prisma.$queryRaw<PaymentTxAggRow[]>`
      SELECT
        COUNT(pt.id) FILTER (WHERE pt.status = 'CAPTURED')::int AS captured_count,
        COUNT(pt.id) FILTER (WHERE pt.status = 'AUTHORIZED')::int AS authorized_count,
        COUNT(pt.id) FILTER (WHERE pt.status = 'FAILED')::int AS failed_count
      FROM payment_transactions pt
      INNER JOIN payment_attempts pa ON pa.id = pt.payment_attempt_id
      INNER JOIN bookings b ON b.id = pa.booking_id
      INNER JOIN showtimes st ON st.id = b.showtime_id
      INNER JOIN events e ON e.id = st.event_id
      WHERE (${isAdmin}::boolean OR e.organizer_id = ${organizerFilterId}::uuid)
        AND (${scopedEventId}::uuid IS NULL OR e.id = ${scopedEventId}::uuid)
    `,
    prisma.$queryRaw<EventPerformanceRow[]>`
      SELECT
        e.id AS event_id,
        e.slug,
        e.title,
        e.status::text AS status,
        v.name AS venue_name,
        v.city AS venue_city,
        (
          SELECT COUNT(*)::int
          FROM showtimes st
          WHERE st.event_id = e.id
        ) AS showtime_count,
        (
          SELECT COUNT(ss.id)::int
          FROM show_seats ss
          INNER JOIN showtimes st ON st.id = ss.showtime_id
          WHERE st.event_id = e.id
        ) AS total_seats,
        (
          SELECT COUNT(ss.id)::int
          FROM show_seats ss
          INNER JOIN showtimes st ON st.id = ss.showtime_id
          WHERE st.event_id = e.id
            AND ss.status = 'BOOKED'
        ) AS booked_seats,
        (
          SELECT COUNT(b.id)::int
          FROM bookings b
          INNER JOIN showtimes st ON st.id = b.showtime_id
          WHERE st.event_id = e.id
            AND b.status = 'CONFIRMED'
        ) AS confirmed_bookings,
        (
          SELECT COALESCE(SUM(b.total_minor), 0)::bigint::int
          FROM bookings b
          INNER JOIN showtimes st ON st.id = b.showtime_id
          WHERE st.event_id = e.id
            AND b.status = 'CONFIRMED'
        ) AS confirmed_revenue_minor
      FROM events e
      INNER JOIN venues v ON v.id = e.venue_id
      WHERE (${isAdmin}::boolean OR e.organizer_id = ${organizerFilterId}::uuid)
        AND (${scopedEventId}::uuid IS NULL OR e.id = ${scopedEventId}::uuid)
      ORDER BY confirmed_revenue_minor DESC, e.created_at DESC
    `,
    prisma.$queryRaw<DailySeriesRow[]>`
      SELECT
        TO_CHAR(b.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date_key,
        COUNT(b.id)::int AS confirmed_bookings,
        COALESCE(SUM(b.total_minor), 0)::bigint::int AS confirmed_revenue_minor
      FROM bookings b
      INNER JOIN showtimes st ON st.id = b.showtime_id
      INNER JOIN events e ON e.id = st.event_id
      WHERE b.status = 'CONFIRMED'
        AND b.confirmed_at IS NOT NULL
        AND (${isAdmin}::boolean OR e.organizer_id = ${organizerFilterId}::uuid)
        AND (${scopedEventId}::uuid IS NULL OR e.id = ${scopedEventId}::uuid)
      GROUP BY date_key
      ORDER BY date_key ASC
    `,
  ]);

  const totals = totalsRows[0] ?? {
    total_bookings: 0,
    confirmed_bookings: 0,
    pending_hold_bookings: 0,
    expired_bookings: 0,
    cancelled_bookings: 0,
    confirmed_revenue_minor: 0,
  };

  const paymentTx = paymentTxRows[0] ?? {
    captured_count: 0,
    authorized_count: 0,
    failed_count: 0,
  };

  const totalBookings = Number(totals.total_bookings);
  const confirmedBookings = Number(totals.confirmed_bookings);
  const expiredBookings = Number(totals.expired_bookings);
  const cancelledBookings = Number(totals.cancelled_bookings);

  return {
    scope: {
      eventId: scopedEventId,
    },
    totals: {
      totalBookings,
      confirmedBookings,
      pendingHoldBookings: Number(totals.pending_hold_bookings),
      expiredBookings,
      cancelledBookings,
      confirmedRevenueMinor: Number(totals.confirmed_revenue_minor),
      currencyCode: 'INR',
    },
    conversion: {
      confirmedRatePercent: roundPercent(confirmedBookings, totalBookings),
      expiredRatePercent: roundPercent(expiredBookings, totalBookings),
      cancelledRatePercent: roundPercent(cancelledBookings, totalBookings),
    },
    paymentTransactions: {
      capturedCount: Number(paymentTx.captured_count),
      authorizedCount: Number(paymentTx.authorized_count),
      failedCount: Number(paymentTx.failed_count),
    },
    eventPerformance: eventPerfRows.map((row) => {
      const totalSeats = Number(row.total_seats);
      const bookedSeats = Number(row.booked_seats);
      return {
        eventId: row.event_id,
        slug: row.slug,
        title: row.title,
        status: row.status,
        venueName: row.venue_name,
        venueCity: row.venue_city,
        showtimeCount: Number(row.showtime_count),
        totalSeats,
        bookedSeats,
        fillRatePercent: roundPercent(bookedSeats, totalSeats),
        confirmedBookings: Number(row.confirmed_bookings),
        confirmedRevenueMinor: Number(row.confirmed_revenue_minor),
        currencyCode: 'INR',
      };
    }),
    dailySeries: dailyRows.map((row) => ({
      date: row.date_key,
      confirmedBookings: Number(row.confirmed_bookings),
      confirmedRevenueMinor: Number(row.confirmed_revenue_minor),
    })),
  };
}
