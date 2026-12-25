import { prisma } from '../../config/prisma.js';
import type { BookingStatus, Prisma } from '../../generated/prisma/client.js';
import {
  emitSeatsUpdatedSafely,
  type SeatEventPublisher,
} from '../realtime/seat-events.publisher.js';

export interface HoldExpiryWorkerOptions {
  batchSize?: number;
  seatEventPublisher?: SeatEventPublisher;
  onBookingError?: (info: { bookingId: string; message: string }) => void;
}

export interface HoldExpiryBatchSummary {
  scanned: number;
  expired: number;
  releasedSeats: number;
  skipped: number;
  failed: number;
}

export interface ExpireBookingHoldResult {
  outcome: 'expired' | 'skipped';
  releasedSeats: number;
  showtimeId?: string;
}

interface CandidateBookingRow {
  id: string;
}

interface LockedBookingRow {
  id: string;
  showtime_id: string;
  status: BookingStatus;
  expires_at: Date;
}

interface FreshDbTimeRow {
  db_now: Date;
}

const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_POLL_INTERVAL_MS = 15_000;

/**
 * Expires a single stale PENDING_HOLD booking inside a short PostgreSQL transaction.
 *
 * Canonical lock hierarchy:
 *   1. bookings (FOR UPDATE SKIP LOCKED)
 *   2. show_seats ordered by id ASC (FOR UPDATE)
 *
 * After all locks are acquired, executes a separate `SELECT clock_timestamp() AS db_now`
 * statement and re-reads booking status/expiry. Releases only seats that are still HELD,
 * still owned by this booking, and whose hold_expires_at <= db_now.
 * Historical booking_items are always preserved.
 */
export async function expireBookingHold(
  bookingId: string,
  hooks?: {
    afterBookingLock?: (tx: Prisma.TransactionClient) => Promise<void>;
    beforeCommit?: (tx: Prisma.TransactionClient) => Promise<void>;
  },
): Promise<ExpireBookingHoldResult> {
  return prisma.$transaction(async (tx) => {
    const lockedBookings = await tx.$queryRaw<LockedBookingRow[]>`
      SELECT
        id,
        showtime_id,
        status,
        expires_at
      FROM bookings
      WHERE id = ${bookingId}::uuid
        AND status = 'PENDING_HOLD'::"BookingStatus"
        AND expires_at <= clock_timestamp()
      FOR UPDATE SKIP LOCKED
    `;

    const booking = lockedBookings[0];
    if (!booking) {
      return { outcome: 'skipped', releasedSeats: 0 };
    }

    if (hooks?.afterBookingLock) {
      await hooks.afterBookingLock(tx);
    }

    const bookingItems = await tx.$queryRaw<Array<{ show_seat_id: string }>>`
      SELECT show_seat_id
      FROM booking_items
      WHERE booking_id = ${booking.id}::uuid
      ORDER BY show_seat_id ASC
    `;
    const showSeatIds = bookingItems.map((item) => item.show_seat_id);

    if (showSeatIds.length > 0) {
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM show_seats
        WHERE id = ANY(${showSeatIds}::uuid[])
        ORDER BY id ASC
        FOR UPDATE
      `;
    }

    // Separate statement executed strictly AFTER all row-locking queries have completed.
    const nowRows = await tx.$queryRaw<FreshDbTimeRow[]>`
      SELECT clock_timestamp() AS db_now
    `;
    const dbNow = nowRows[0].db_now;

    // Re-read booking status and expiry after acquiring all locks.
    const freshBookings = await tx.$queryRaw<Array<{ status: BookingStatus; expires_at: Date }>>`
      SELECT status, expires_at
      FROM bookings
      WHERE id = ${booking.id}::uuid
    `;
    const freshBooking = freshBookings[0];
    if (
      !freshBooking ||
      freshBooking.status !== 'PENDING_HOLD' ||
      freshBooking.expires_at.getTime() > dbNow.getTime()
    ) {
      return { outcome: 'skipped', releasedSeats: 0 };
    }

    let releasedSeats = 0;
    if (showSeatIds.length > 0) {
      // Do not expire the booking or release any seats if a still-owned HELD seat
      // has a missing or future hold_expires_at relative to fresh dbNow.
      const unexpiredOwnedSeats = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM show_seats
        WHERE id = ANY(${showSeatIds}::uuid[])
          AND status = 'HELD'::"ShowSeatStatus"
          AND current_booking_id = ${booking.id}::uuid
          AND (hold_expires_at IS NULL OR hold_expires_at > ${dbNow}::timestamptz)
        LIMIT 1
      `;
      if (unexpiredOwnedSeats.length > 0) {
        return { outcome: 'skipped', releasedSeats: 0 };
      }

      releasedSeats = await tx.$executeRaw`
        UPDATE show_seats
        SET
          status = 'AVAILABLE'::"ShowSeatStatus",
          current_booking_id = NULL,
          hold_expires_at = NULL,
          version = version + 1
        WHERE id = ANY(${showSeatIds}::uuid[])
          AND status = 'HELD'::"ShowSeatStatus"
          AND current_booking_id = ${booking.id}::uuid
          AND hold_expires_at IS NOT NULL
          AND hold_expires_at <= ${dbNow}::timestamptz
      `;
    }

    const updatedBookings = await tx.$executeRaw`
      UPDATE bookings
      SET status = 'EXPIRED'::"BookingStatus"
      WHERE id = ${booking.id}::uuid
        AND status = 'PENDING_HOLD'::"BookingStatus"
    `;

    if (updatedBookings !== 1) {
      return { outcome: 'skipped', releasedSeats: 0 };
    }

    if (hooks?.beforeCommit) {
      await hooks.beforeCommit(tx);
    }

    return {
      outcome: 'expired',
      releasedSeats,
      showtimeId: booking.showtime_id,
    };
  });
}

/**
 * Discovers a bounded batch of expired PENDING_HOLD bookings without holding locks,
 * then processes each booking in its own short transaction using FOR UPDATE SKIP LOCKED.
 */
export async function runHoldExpiryBatch(
  options: HoldExpiryWorkerOptions = {},
): Promise<HoldExpiryBatchSummary> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;

  const candidates = await prisma.$queryRaw<CandidateBookingRow[]>`
    SELECT id
    FROM bookings
    WHERE status = 'PENDING_HOLD'::"BookingStatus"
      AND expires_at <= clock_timestamp()
    ORDER BY expires_at ASC, id ASC
    LIMIT ${batchSize}
  `;

  const summary: HoldExpiryBatchSummary = {
    scanned: candidates.length,
    expired: 0,
    releasedSeats: 0,
    skipped: 0,
    failed: 0,
  };

  for (const candidate of candidates) {
    try {
      const result = await expireBookingHold(candidate.id);
      if (result.outcome === 'expired') {
        summary.expired += 1;
        summary.releasedSeats += result.releasedSeats;
        // Emit strictly AFTER expireBookingHold() has committed and only when seats were released.
        if (result.releasedSeats > 0 && result.showtimeId) {
          await emitSeatsUpdatedSafely(options.seatEventPublisher, result.showtimeId);
        }
      } else {
        summary.skipped += 1;
      }
    } catch (error) {
      summary.failed += 1;
      const message =
        error instanceof Error
          ? error.message.replace(/\s+/g, ' ').trim().slice(0, 200)
          : 'Unexpected error while expiring booking hold.';
      options.onBookingError?.({ bookingId: candidate.id, message });
    }
  }

  return summary;
}

export interface HoldExpiryWorkerHandle {
  stop: () => Promise<void>;
  isRunning: () => boolean;
}

/**
 * Starts a polling hold-expiry loop with in-process overlap protection
 * and graceful shutdown support.
 */
export function startHoldExpiryWorker(
  options: HoldExpiryWorkerOptions & {
    pollIntervalMs?: number;
    onBatch?: (summary: HoldExpiryBatchSummary) => void;
    onError?: (error: unknown) => void;
  } = {},
): HoldExpiryWorkerHandle {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  let stopped = false;
  let activeRun: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;

  const tick = () => {
    if (stopped || activeRun) return;

    activeRun = (async () => {
      try {
        const summary = await runHoldExpiryBatch({
          batchSize: options.batchSize,
          seatEventPublisher: options.seatEventPublisher,
          onBookingError: options.onBookingError,
        });
        options.onBatch?.(summary);
      } catch (error) {
        options.onError?.(error);
      } finally {
        activeRun = null;
        if (!stopped) {
          timer = setTimeout(tick, pollIntervalMs);
        }
      }
    })();
  };

  timer = setTimeout(tick, 0);

  return {
    isRunning: () => activeRun !== null,
    stop: async () => {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (activeRun) {
        await activeRun;
      }
    },
  };
}
