import crypto from 'node:crypto';
import { prisma } from '../../config/prisma.js';
import type {
  BookingStatus,
  IdempotencyScope,
  Prisma,
  ShowSeatStatus,
} from '../../generated/prisma/client.js';
import { AppError } from '../../shared/errors.js';
import {
  emitSeatsUpdatedSafely,
  type SeatEventPublisher,
} from '../realtime/seat-events.publisher.js';
import {
  HOLD_DURATION_SECONDS,
  type CustomerBookingDetailDto,
  type CustomerBookingListResponse,
  type HoldBookingResponse,
  type ListBookingsQuery,
} from './bookings.schema.js';

interface LockedShowSeatRow {
  id: string;
  seat_id: string;
  status: ShowSeatStatus;
  current_booking_id: string | null;
  hold_expires_at: Date | null;
  price_minor: number;
  currency_code: string;
  db_now: Date;
}

interface LockedBookingRow {
  id: string;
  user_id: string;
  showtime_id: string;
  status: BookingStatus;
  total_minor: number;
  currency_code: string;
  expires_at: Date;
  confirmed_at: Date | null;
  created_at: Date;
  db_now: Date;
}

interface ExistingIdempotencyRow {
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
}

export interface BookingOperationResult {
  status: number;
  body: Record<string, unknown> | HoldBookingResponse;
}

type IdempotencyClaimResult =
  | { claimed: true; claimId: string }
  | { claimed: false; status: number; body: Record<string, unknown> };

function hashCanonical(payload: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function claimOrReplayIdempotency(
  tx: Prisma.TransactionClient,
  params: {
    userId: string;
    scope: IdempotencyScope;
    idempotencyKey: string;
    requestHash: string;
  },
): Promise<IdempotencyClaimResult> {
  const newClaimId = crypto.randomUUID();

  const claimedRows = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO idempotency_keys (id, user_id, scope, idempotency_key, request_hash)
    VALUES (
      ${newClaimId}::uuid,
      ${params.userId}::uuid,
      ${params.scope}::"IdempotencyScope",
      ${params.idempotencyKey},
      ${params.requestHash}
    )
    ON CONFLICT (user_id, scope, idempotency_key) DO NOTHING
    RETURNING id
  `;

  if (claimedRows.length > 0) {
    return { claimed: true, claimId: claimedRows[0].id };
  }

  // FOR SHARE waits if the winning transaction holding this key is still in flight.
  const existingRows = await tx.$queryRaw<ExistingIdempotencyRow[]>`
    SELECT request_hash, response_status, response_body
    FROM idempotency_keys
    WHERE user_id = ${params.userId}::uuid
      AND scope = ${params.scope}::"IdempotencyScope"
      AND idempotency_key = ${params.idempotencyKey}
    FOR SHARE
  `;

  const existing = existingRows[0];
  if (!existing || existing.response_status === null) {
    throw new AppError(
      409,
      'IDEMPOTENCY_KEY_IN_PROGRESS',
      'A request with this Idempotency-Key did not complete cleanly. Please retry.',
    );
  }

  if (existing.request_hash !== params.requestHash) {
    throw new AppError(
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
      'This Idempotency-Key was already used with a different request.',
    );
  }

  return {
    claimed: false,
    status: existing.response_status,
    body: (existing.response_body ?? {}) as Record<string, unknown>,
  };
}

async function saveIdempotencyOutcome(
  tx: Prisma.TransactionClient,
  claimId: string,
  status: number,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  await tx.idempotencyKey.update({
    where: { id: claimId },
    data: {
      responseStatus: status,
      responseBody: body as Prisma.InputJsonValue,
    },
  });

  return {
    status,
    body: body as Record<string, unknown>,
  };
}

/**
 * Atomically acquires a 300-second temporary hold for 1..6 seats in a showtime.
 * Lock hierarchy: Idempotency -> sorted show_seats (id ASC).
 * Never locks a prior stale booking row when replacing an expired hold.
 */
export async function acquireSeatHold(params: {
  userId: string;
  showId: string;
  seatIds: string[];
  idempotencyKey: string;
  seatEventPublisher?: SeatEventPublisher;
}): Promise<BookingOperationResult> {
  const { userId, showId, idempotencyKey } = params;
  const sortedSeatIds = [...params.seatIds].sort();
  const requestHash = hashCanonical({ showId, seatIds: sortedSeatIds });

  let createdNewHold = false;

  const result = await prisma.$transaction(async (tx) => {
    const claim = await claimOrReplayIdempotency(tx, {
      userId,
      scope: 'HOLD_CREATE',
      idempotencyKey,
      requestHash,
    });

    if (!claim.claimed) {
      return { status: claim.status, body: claim.body };
    }

    const { claimId } = claim;

    const eligibleShowtimes = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT st.id
      FROM showtimes st
      INNER JOIN events e ON e.id = st.event_id
      WHERE st.id = ${showId}::uuid
        AND e.status = 'PUBLISHED'
        AND st.status IN ('SCHEDULED', 'ON_SALE')
        AND st.starts_at > clock_timestamp()
      LIMIT 1
    `;

    if (eligibleShowtimes.length === 0) {
      return saveIdempotencyOutcome(tx, claimId, 404, {
        error: 'SHOWTIME_NOT_FOUND',
        message: 'Showtime not found or not available for booking.',
      });
    }

    const lockedSeats = await tx.$queryRaw<LockedShowSeatRow[]>`
      SELECT
        id,
        seat_id,
        status,
        current_booking_id,
        hold_expires_at,
        price_minor,
        currency_code,
        clock_timestamp() AS db_now
      FROM show_seats
      WHERE showtime_id = ${showId}::uuid
        AND seat_id = ANY(${sortedSeatIds}::uuid[])
      ORDER BY id ASC
      FOR UPDATE
    `;

    if (lockedSeats.length !== sortedSeatIds.length) {
      const foundSeatIds = new Set(lockedSeats.map((s) => s.seat_id));
      const missingSeatIds = sortedSeatIds.filter((id) => !foundSeatIds.has(id));
      return saveIdempotencyOutcome(tx, claimId, 400, {
        error: 'SEATS_NOT_IN_SHOWTIME',
        message: 'One or more requested seats do not belong to this showtime.',
        missingSeatIds,
      });
    }

    // Use PostgreSQL clock_timestamp() captured AFTER acquiring the row locks
    const dbNow = lockedSeats[lockedSeats.length - 1].db_now;

    // Revalidate showtime eligibility AFTER acquiring show_seats FOR UPDATE locks
    const stillEligible = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT st.id
      FROM showtimes st
      INNER JOIN events e ON e.id = st.event_id
      WHERE st.id = ${showId}::uuid
        AND e.status = 'PUBLISHED'
        AND st.status IN ('SCHEDULED', 'ON_SALE')
        AND st.starts_at > ${dbNow}::timestamptz
      LIMIT 1
    `;

    if (stillEligible.length === 0) {
      return saveIdempotencyOutcome(tx, claimId, 404, {
        error: 'SHOWTIME_NOT_FOUND',
        message: 'Showtime is no longer available for booking.',
      });
    }

    const conflictingSeatIds: string[] = [];

    for (const seat of lockedSeats) {
      const isAvailable = seat.status === 'AVAILABLE';
      const isExpiredHold =
        seat.status === 'HELD' &&
        seat.hold_expires_at !== null &&
        seat.hold_expires_at.getTime() <= dbNow.getTime();

      if (!isAvailable && !isExpiredHold) {
        conflictingSeatIds.push(seat.seat_id);
      }
    }

    if (conflictingSeatIds.length > 0) {
      return saveIdempotencyOutcome(tx, claimId, 409, {
        error: 'SEATS_UNAVAILABLE',
        message: 'One or more requested seats are no longer available.',
        conflictingSeatIds,
      });
    }

    const totalMinor = lockedSeats.reduce((sum, s) => sum + s.price_minor, 0);
    const currencyCode = lockedSeats[0].currency_code;
    const expiresAt = new Date(dbNow.getTime() + HOLD_DURATION_SECONDS * 1000);

    const booking = await tx.booking.create({
      data: {
        userId,
        showtimeId: showId,
        status: 'PENDING_HOLD',
        totalMinor,
        currencyCode,
        expiresAt,
      },
      select: {
        id: true,
        showtimeId: true,
        status: true,
        totalMinor: true,
        currencyCode: true,
        expiresAt: true,
        createdAt: true,
      },
    });

    await tx.bookingItem.createMany({
      data: lockedSeats.map((seat) => ({
        bookingId: booking.id,
        showSeatId: seat.id,
        priceMinor: seat.price_minor,
        currencyCode: seat.currency_code,
      })),
    });

    const lockedShowSeatIds = lockedSeats.map((s) => s.id);
    await tx.$executeRaw`
      UPDATE show_seats
      SET
        status = 'HELD'::"ShowSeatStatus",
        current_booking_id = ${booking.id}::uuid,
        hold_expires_at = ${expiresAt}::timestamptz,
        version = version + 1
      WHERE id = ANY(${lockedShowSeatIds}::uuid[])
    `;

    const responseBody: HoldBookingResponse = {
      booking: {
        id: booking.id,
        showtimeId: booking.showtimeId,
        status: 'PENDING_HOLD',
        totalMinor: booking.totalMinor,
        currencyCode: booking.currencyCode,
        expiresAt: booking.expiresAt.toISOString(),
        createdAt: booking.createdAt.toISOString(),
        items: lockedSeats.map((seat) => ({
          showSeatId: seat.id,
          seatId: seat.seat_id,
          priceMinor: seat.price_minor,
          currencyCode: seat.currency_code,
        })),
      },
    };

    createdNewHold = true;
    return saveIdempotencyOutcome(tx, claimId, 201, responseBody);
  });

  // Emit strictly AFTER the transaction has committed and only for a newly created hold
  // (never for idempotent replays or rejected outcomes).
  if (createdNewHold) {
    await emitSeatsUpdatedSafely(params.seatEventPublisher, showId);
  }

  return result;
}

/**
 * Releases an active PENDING_HOLD booking.
 * Lock hierarchy: Booking (FOR UPDATE) -> sorted show_seats (id ASC FOR UPDATE).
 * Never releases seats owned by a newer booking.
 */
export async function releasePendingHold(params: {
  userId: string;
  bookingId: string;
  seatEventPublisher?: SeatEventPublisher;
}): Promise<BookingOperationResult> {
  const { userId, bookingId } = params;

  let committedShowtimeId: string | null = null;
  let committedReleasedCount = 0;

  const result = await prisma.$transaction(async (tx) => {
    const bookingRows = await tx.$queryRaw<LockedBookingRow[]>`
      SELECT
        id,
        user_id,
        showtime_id,
        status,
        total_minor,
        currency_code,
        expires_at,
        confirmed_at,
        created_at,
        clock_timestamp() AS db_now
      FROM bookings
      WHERE id = ${bookingId}::uuid
      FOR UPDATE
    `;

    const booking = bookingRows[0];
    if (!booking) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
    }

    if (booking.user_id !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to release this booking.');
    }

    if (booking.status === 'CONFIRMED') {
      throw new AppError(
        409,
        'CONFIRMED_BOOKING_IMMUTABLE',
        'Confirmed bookings cannot be cancelled in the MVP.',
      );
    }

    if (booking.status === 'CANCELLED' || booking.status === 'EXPIRED') {
      return {
        status: 200,
        body: {
          booking: {
            id: booking.id,
            status: booking.status,
          },
          releasedSeatCount: 0,
        },
      };
    }

    const bookingItems = await tx.bookingItem.findMany({
      where: { bookingId: booking.id },
      select: { showSeatId: true },
    });
    const showSeatIds = bookingItems.map((i) => i.showSeatId).sort();

    let dbNow = booking.db_now;
    let releasedSeatCount = 0;

    if (showSeatIds.length > 0) {
      const lockedSeats = await tx.$queryRaw<LockedShowSeatRow[]>`
        SELECT
          id,
          seat_id,
          status,
          current_booking_id,
          hold_expires_at,
          price_minor,
          currency_code,
          clock_timestamp() AS db_now
        FROM show_seats
        WHERE id = ANY(${showSeatIds}::uuid[])
        ORDER BY id ASC
        FOR UPDATE
      `;

      if (lockedSeats.length > 0) {
        dbNow = lockedSeats[lockedSeats.length - 1].db_now;
      }

      // Release ONLY seats still owned by this booking
      releasedSeatCount = await tx.$executeRaw`
        UPDATE show_seats
        SET
          status = 'AVAILABLE'::"ShowSeatStatus",
          current_booking_id = NULL,
          hold_expires_at = NULL,
          version = version + 1
        WHERE id = ANY(${showSeatIds}::uuid[])
          AND status = 'HELD'::"ShowSeatStatus"
          AND current_booking_id = ${booking.id}::uuid
      `;
    }

    const nextStatus: BookingStatus =
      booking.expires_at.getTime() <= dbNow.getTime() ? 'EXPIRED' : 'CANCELLED';

    await tx.$executeRaw`
      UPDATE bookings
      SET status = ${nextStatus}::"BookingStatus"
      WHERE id = ${booking.id}::uuid
    `;

    committedShowtimeId = booking.showtime_id;
    committedReleasedCount = releasedSeatCount;

    return {
      status: 200,
      body: {
        booking: {
          id: booking.id,
          status: nextStatus,
        },
        releasedSeatCount,
      },
    };
  });

  // Emit strictly AFTER the transaction has committed and only when seats were actually released.
  if (committedShowtimeId && committedReleasedCount > 0) {
    await emitSeatsUpdatedSafely(params.seatEventPublisher, committedShowtimeId);
  }

  return result;
}

export async function listCustomerBookings(
  userId: string,
  query: ListBookingsQuery,
): Promise<CustomerBookingListResponse> {
  const skip = (query.page - 1) * query.limit;
  const where: Prisma.BookingWhereInput = { userId };

  const [total, rows] = await Promise.all([
    prisma.booking.count({ where }),
    prisma.booking.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip,
      take: query.limit,
      select: {
        id: true,
        status: true,
        totalMinor: true,
        currencyCode: true,
        expiresAt: true,
        confirmedAt: true,
        createdAt: true,
        _count: {
          select: { items: true },
        },
        showtime: {
          select: {
            id: true,
            startsAt: true,
            event: {
              select: {
                slug: true,
                title: true,
                venue: {
                  select: {
                    name: true,
                    city: true,
                  },
                },
              },
            },
          },
        },
      },
    }),
  ]);

  return {
    bookings: rows.map((row) => ({
      id: row.id,
      status: row.status,
      totalMinor: row.totalMinor,
      currencyCode: row.currencyCode,
      expiresAt: row.status === 'PENDING_HOLD' ? row.expiresAt.toISOString() : null,
      confirmedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      itemCount: row._count.items,
      event: {
        slug: row.showtime.event.slug,
        title: row.showtime.event.title,
        venueName: row.showtime.event.venue.name,
        venueCity: row.showtime.event.venue.city,
      },
      showtime: {
        id: row.showtime.id,
        startsAt: row.showtime.startsAt.toISOString(),
      },
    })),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    },
  };
}

export async function getCustomerBookingById(
  userId: string,
  bookingId: string,
): Promise<{ booking: CustomerBookingDetailDto }> {
  const row = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      userId: true,
      status: true,
      totalMinor: true,
      currencyCode: true,
      expiresAt: true,
      confirmedAt: true,
      createdAt: true,
      showtime: {
        select: {
          id: true,
          startsAt: true,
          status: true,
          event: {
            select: {
              id: true,
              slug: true,
              title: true,
              category: true,
              venue: {
                select: {
                  name: true,
                  city: true,
                },
              },
            },
          },
        },
      },
      items: {
        select: {
          showSeatId: true,
          priceMinor: true,
          currencyCode: true,
          showSeat: {
            select: {
              seatId: true,
              seat: {
                select: {
                  section: true,
                  rowLabel: true,
                  seatNumber: true,
                },
              },
            },
          },
        },
      },
      paymentAttempts: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          provider: true,
          providerOrderId: true,
          amountMinor: true,
          currencyCode: true,
          status: true,
          failureCode: true,
          failureDescription: true,
          createdAt: true,
          updatedAt: true,
          transactions: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              providerPaymentId: true,
              amountMinor: true,
              currencyCode: true,
              status: true,
              failureCode: true,
              failureDescription: true,
              capturedAt: true,
              createdAt: true,
              updatedAt: true,
            },
          },
        },
      },
    },
  });

  if (!row) {
    throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
  }

  if (row.userId !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this booking.');
  }

  return {
    booking: {
      id: row.id,
      status: row.status,
      totalMinor: row.totalMinor,
      currencyCode: row.currencyCode,
      expiresAt: row.status === 'PENDING_HOLD' ? row.expiresAt.toISOString() : null,
      confirmedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      event: {
        id: row.showtime.event.id,
        slug: row.showtime.event.slug,
        title: row.showtime.event.title,
        category: row.showtime.event.category,
        venueName: row.showtime.event.venue.name,
        venueCity: row.showtime.event.venue.city,
      },
      showtime: {
        id: row.showtime.id,
        startsAt: row.showtime.startsAt.toISOString(),
        status: row.showtime.status,
      },
      items: row.items.map((item) => ({
        showSeatId: item.showSeatId,
        seatId: item.showSeat.seatId,
        section: item.showSeat.seat.section,
        rowLabel: item.showSeat.seat.rowLabel,
        seatNumber: item.showSeat.seat.seatNumber,
        priceMinor: item.priceMinor,
        currencyCode: item.currencyCode,
      })),
      paymentAttempts: row.paymentAttempts.map((pa) => ({
        id: pa.id,
        provider: pa.provider,
        providerOrderId: pa.providerOrderId,
        amountMinor: pa.amountMinor,
        currencyCode: pa.currencyCode,
        status: pa.status,
        failureCode: pa.failureCode,
        failureDescription: pa.failureDescription,
        createdAt: pa.createdAt.toISOString(),
        updatedAt: pa.updatedAt.toISOString(),
        transactions: pa.transactions.map((tx) => ({
          id: tx.id,
          providerPaymentId: tx.providerPaymentId,
          amountMinor: tx.amountMinor,
          currencyCode: tx.currencyCode,
          status: tx.status,
          failureCode: tx.failureCode,
          failureDescription: tx.failureDescription,
          capturedAt: tx.capturedAt ? tx.capturedAt.toISOString() : null,
          createdAt: tx.createdAt.toISOString(),
          updatedAt: tx.updatedAt.toISOString(),
        })),
      })),
    },
  };
}
