import { prisma } from '../../config/prisma.js';
import { AppError } from '../../shared/errors.js';
import type {
  EffectiveSeatStatus,
  PublicShowSeatsResponse,
} from './shows.schema.js';

interface PublicShowSeatRow {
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
  effective_status: EffectiveSeatStatus;
}

/**
 * Checks whether a showtime is publicly accessible without loading seat inventory.
 * Eligible means: parent event is PUBLISHED, showtime is SCHEDULED or ON_SALE,
 * and starts_at is strictly in the future according to PostgreSQL NOW().
 */
export async function isShowtimePubliclyAccessible(showId: string): Promise<boolean> {
  const eligibleShowtimes = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT st.id
    FROM showtimes st
    INNER JOIN events e ON e.id = st.event_id
    WHERE st.id = ${showId}::uuid
      AND e.status = 'PUBLISHED'
      AND st.status IN ('SCHEDULED', 'ON_SALE')
      AND st.starts_at > NOW()
    LIMIT 1
  `;

  return eligibleShowtimes.length > 0;
}

export async function getPublicShowSeats(
  showId: string,
): Promise<PublicShowSeatsResponse> {
  // Verify showtime is publicly accessible using PostgreSQL NOW()
  const isAccessible = await isShowtimePubliclyAccessible(showId);

  if (!isAccessible) {
    throw new AppError(404, 'SHOWTIME_NOT_FOUND', 'Showtime not found.');
  }

  // Read-only projection: expired HELD seats are returned as AVAILABLE using SQL NOW()
  // without mutating any rows or exposing currentBookingId / holdExpiresAt.
  const rows = await prisma.$queryRaw<PublicShowSeatRow[]>`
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
  `;

  return {
    showtimeId: showId,
    seats: rows.map((row) => ({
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
  };
}
