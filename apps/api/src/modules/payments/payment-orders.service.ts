import crypto from 'node:crypto';
import { prisma } from '../../config/prisma.js';
import type {
  BookingStatus,
  PaymentOrderStatus,
  PaymentTransactionStatus,
  Prisma,
  ShowSeatStatus,
} from '../../generated/prisma/client.js';
import { AppError } from '../../shared/errors.js';
import {
  createRazorpayClient,
  RazorpayMalformedResponseError,
  RazorpayNetworkError,
  RazorpayProviderError,
  type RazorpayClient,
  type RazorpayOrder,
} from './razorpay.client.js';
import { getRazorpayApiConfig, RazorpayConfigError } from './razorpay.config.js';

const STALE_CREATING_ORDER_MS = 15_000;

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

interface LockedShowSeatRow {
  id: string;
  seat_id: string;
  status: ShowSeatStatus;
  current_booking_id: string | null;
  hold_expires_at: Date | null;
  db_now: Date;
}

interface LockedPaymentAttemptRow {
  id: string;
  booking_id: string;
  idempotency_key: string;
  provider_order_id: string | null;
  amount_minor: number;
  currency_code: string;
  status: PaymentOrderStatus;
  failure_code: string | null;
  failure_description: string | null;
  updated_at: Date;
}

interface LockedProgressedTransactionRow {
  id: string;
  status: PaymentTransactionStatus;
}

interface ExistingIdempotencyRow {
  id: string;
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
}

interface AttemptSnapshot {
  id: string;
  bookingId: string;
  idempotencyKey: string;
  providerOrderId: string | null;
  amountMinor: number;
  currencyCode: string;
  status: PaymentOrderStatus;
  failureCode: string | null;
  failureDescription: string | null;
  updatedAt: Date;
}

export interface PaymentOrderOperationResult {
  status: number;
  body: Record<string, unknown>;
}

function hashCanonical(payload: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function mapAttemptRow(row: LockedPaymentAttemptRow): AttemptSnapshot {
  return {
    id: row.id,
    bookingId: row.booking_id,
    idempotencyKey: row.idempotency_key,
    providerOrderId: row.provider_order_id,
    amountMinor: row.amount_minor,
    currencyCode: row.currency_code,
    status: row.status,
    failureCode: row.failure_code,
    failureDescription: row.failure_description,
    updatedAt: row.updated_at,
  };
}

function buildCheckoutResponseBody(params: {
  keyId: string;
  attempt: {
    id: string;
    bookingId: string;
    providerOrderId: string;
    amountMinor: number;
    currencyCode: string;
    status: PaymentOrderStatus;
  };
}): Record<string, unknown> {
  return {
    paymentAttempt: {
      id: params.attempt.id,
      bookingId: params.attempt.bookingId,
      provider: 'RAZORPAY',
      providerOrderId: params.attempt.providerOrderId,
      amountMinor: params.attempt.amountMinor,
      currencyCode: params.attempt.currencyCode,
      status: params.attempt.status,
    },
    checkout: {
      keyId: params.keyId,
      orderId: params.attempt.providerOrderId,
      amountMinor: params.attempt.amountMinor,
      currencyCode: params.attempt.currencyCode,
    },
  };
}

function buildFailedAttemptBody(attempt: {
  id: string;
  bookingId: string;
  status: PaymentOrderStatus;
  failureCode: string | null;
  failureDescription: string | null;
}): Record<string, unknown> {
  return {
    error: 'PAYMENT_ORDER_FAILED',
    message: attempt.failureDescription ?? 'Payment provider rejected order creation.',
    paymentAttempt: {
      id: attempt.id,
      bookingId: attempt.bookingId,
      status: attempt.status,
      failureCode: attempt.failureCode,
      failureDescription: attempt.failureDescription,
    },
  };
}

function orderMatchesAttempt(
  order: RazorpayOrder,
  attempt: Pick<AttemptSnapshot, 'id' | 'amountMinor' | 'currencyCode'>,
): boolean {
  return (
    order.id.length > 0 &&
    order.receipt === attempt.id &&
    order.amount === attempt.amountMinor &&
    order.currency === attempt.currencyCode
  );
}

/**
 * Canonical lock step 2: Lock booking row FOR UPDATE and verify ownership + PENDING_HOLD status.
 */
async function lockAndValidateBooking(
  tx: Prisma.TransactionClient,
  params: { userId: string; bookingId: string },
): Promise<
  | { ok: true; booking: LockedBookingRow }
  | { ok: false; status: number; body: Record<string, unknown> }
> {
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
    WHERE id = ${params.bookingId}::uuid
    FOR UPDATE
  `;

  const booking = bookingRows[0];
  if (!booking) {
    return {
      ok: false,
      status: 404,
      body: {
        error: 'BOOKING_NOT_FOUND',
        message: 'Booking not found.',
      },
    };
  }

  if (booking.user_id !== params.userId) {
    return {
      ok: false,
      status: 403,
      body: {
        error: 'FORBIDDEN',
        message: 'You do not have permission to pay for this booking.',
      },
    };
  }

  if (booking.status === 'CONFIRMED') {
    return {
      ok: false,
      status: 409,
      body: {
        error: 'ALREADY_CONFIRMED',
        message: 'Booking is already confirmed.',
      },
    };
  }

  if (booking.status === 'CANCELLED') {
    return {
      ok: false,
      status: 409,
      body: {
        error: 'BOOKING_CANCELLED',
        message: 'Cancelled bookings cannot be paid.',
      },
    };
  }

  if (booking.status === 'EXPIRED') {
    return {
      ok: false,
      status: 409,
      body: {
        error: 'HOLD_EXPIRED',
        message: 'Booking hold has expired.',
      },
    };
  }

  return { ok: true, booking };
}

/**
 * Canonical lock step 3 (active attempt lookup):
 * Must be called AFTER locking the bookings row.
 */
async function lockActivePaymentAttemptForBooking(
  tx: Prisma.TransactionClient,
  bookingId: string,
): Promise<AttemptSnapshot | null> {
  const rows = await tx.$queryRaw<LockedPaymentAttemptRow[]>`
    SELECT
      id,
      booking_id,
      idempotency_key,
      provider_order_id,
      amount_minor,
      currency_code,
      status,
      failure_code,
      failure_description,
      updated_at
    FROM payment_attempts
    WHERE booking_id = ${bookingId}::uuid
      AND status <> 'FAILED'::"PaymentOrderStatus"
    ORDER BY created_at DESC
    LIMIT 1
    FOR UPDATE
  `;

  return rows[0] ? mapAttemptRow(rows[0]) : null;
}

/**
 * Canonical lock step 4: Check and lock any AUTHORIZED or CAPTURED child
 * PaymentTransaction for the given PaymentAttempt.
 * Must be called AFTER locking the parent PaymentAttempt row and BEFORE show_seats.
 */
async function lockProgressedTransactionForAttempt(
  tx: Prisma.TransactionClient,
  paymentAttemptId: string,
): Promise<LockedProgressedTransactionRow | null> {
  const rows = await tx.$queryRaw<LockedProgressedTransactionRow[]>`
    SELECT id, status
    FROM payment_transactions
    WHERE payment_attempt_id = ${paymentAttemptId}::uuid
      AND status IN (
        'AUTHORIZED'::"PaymentTransactionStatus",
        'CAPTURED'::"PaymentTransactionStatus"
      )
    ORDER BY id ASC
    LIMIT 1
    FOR UPDATE
  `;

  return rows[0] ?? null;
}

/**
 * Canonical lock step 4: Lock show_seats rows ordered by ID ASC FOR UPDATE
 * and verify expiry, ownership, and showtime eligibility using fresh clock_timestamp().
 */
async function lockAndValidateSeatsAndShowtime(
  tx: Prisma.TransactionClient,
  params: { booking: LockedBookingRow; markExpiredIfInvalid: boolean },
): Promise<
  | { ok: true; dbNow: Date }
  | { ok: false; status: number; body: Record<string, unknown> }
> {
  const { booking } = params;

  const bookingItems = await tx.bookingItem.findMany({
    where: { bookingId: booking.id },
    select: { showSeatId: true },
  });
  const showSeatIds = bookingItems.map((item) => item.showSeatId).sort();

  if (showSeatIds.length === 0) {
    if (params.markExpiredIfInvalid) {
      await tx.$executeRaw`
        UPDATE bookings
        SET status = 'EXPIRED'::"BookingStatus"
        WHERE id = ${booking.id}::uuid
          AND status = 'PENDING_HOLD'::"BookingStatus"
      `;
    }
    return {
      ok: false,
      status: 409,
      body: {
        error: 'HOLD_EXPIRED',
        message: 'Booking has no associated seats.',
      },
    };
  }

  const lockedSeats = await tx.$queryRaw<LockedShowSeatRow[]>`
    SELECT
      id,
      seat_id,
      status,
      current_booking_id,
      hold_expires_at,
      clock_timestamp() AS db_now
    FROM show_seats
    WHERE id = ANY(${showSeatIds}::uuid[])
    ORDER BY id ASC
    FOR UPDATE
  `;

  const dbNow = lockedSeats[lockedSeats.length - 1].db_now;

  const bookingExpired = booking.expires_at.getTime() <= dbNow.getTime();
  const allSeatsStillOwned =
    lockedSeats.length === showSeatIds.length &&
    lockedSeats.every(
      (seat) =>
        seat.status === 'HELD' &&
        seat.current_booking_id === booking.id &&
        seat.hold_expires_at !== null &&
        seat.hold_expires_at.getTime() > dbNow.getTime(),
    );

  if (bookingExpired || !allSeatsStillOwned) {
    if (params.markExpiredIfInvalid) {
      await tx.$executeRaw`
        UPDATE bookings
        SET status = 'EXPIRED'::"BookingStatus"
        WHERE id = ${booking.id}::uuid
          AND status = 'PENDING_HOLD'::"BookingStatus"
      `;
    }
    return {
      ok: false,
      status: 409,
      body: {
        error: 'HOLD_EXPIRED',
        message: 'Your seat hold has expired or one or more seats were reclaimed.',
      },
    };
  }

  const eligibleShowtime = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT st.id
    FROM showtimes st
    INNER JOIN events e ON e.id = st.event_id
    WHERE st.id = ${booking.showtime_id}::uuid
      AND e.status = 'PUBLISHED'
      AND st.status IN ('SCHEDULED', 'ON_SALE')
      AND st.starts_at > ${dbNow}::timestamptz
    LIMIT 1
  `;

  if (eligibleShowtime.length === 0) {
    return {
      ok: false,
      status: 409,
      body: {
        error: 'SHOWTIME_NOT_AVAILABLE',
        message: 'Showtime is no longer available for payment.',
      },
    };
  }

  return { ok: true, dbNow };
}

async function saveIdempotencyOutcome(
  tx: Prisma.TransactionClient,
  claimId: string,
  status: number,
  body: Record<string, unknown>,
): Promise<PaymentOrderOperationResult> {
  await tx.idempotencyKey.update({
    where: { id: claimId },
    data: {
      responseStatus: status,
      responseBody: body as Prisma.InputJsonValue,
    },
  });

  return { status, body };
}

/**
 * Resolves an existing non-FAILED PaymentAttempt under canonical lock order.
 * Caller must already hold locks on:
 *   1. idempotency_keys
 *   2. bookings
 *   3. payment_attempts
 */
async function resolveExistingActiveAttempt(
  tx: Prisma.TransactionClient,
  params: {
    claimId: string;
    booking: LockedBookingRow;
    attempt: AttemptSnapshot;
    keyId: string;
    staleThresholdMs: number;
  },
): Promise<
  | { action: 'RETURN'; result: PaymentOrderOperationResult }
  | { action: 'RECONCILE'; claimId: string; attempt: AttemptSnapshot }
> {
  const { claimId, booking, attempt, keyId, staleThresholdMs } = params;

  if (attempt.status === 'ORDER_CREATED' && attempt.providerOrderId) {
    // Lock step 4: Inspect child PaymentTransactions before reusing the order.
    const progressedTx = await lockProgressedTransactionForAttempt(tx, attempt.id);
    if (progressedTx) {
      const saved = await saveIdempotencyOutcome(tx, claimId, 409, {
        error: 'PAYMENT_ATTEMPT_ALREADY_PROGRESSED',
        message: `Order already has a payment transaction in status ${progressedTx.status}.`,
        paymentAttempt: {
          id: attempt.id,
          bookingId: attempt.bookingId,
          status: attempt.status,
        },
        paymentTransaction: {
          id: progressedTx.id,
          status: progressedTx.status,
        },
      });
      return { action: 'RETURN', result: saved };
    }

    // Lock step 5: show_seats (id ASC) — all child transactions are FAILED (or none exist),
    // so reuse the same Razorpay Order if the hold remains valid.
    const seatCheck = await lockAndValidateSeatsAndShowtime(tx, {
      booking,
      markExpiredIfInvalid: true,
    });
    if (!seatCheck.ok) {
      const saved = await saveIdempotencyOutcome(tx, claimId, seatCheck.status, seatCheck.body);
      return { action: 'RETURN', result: saved };
    }

    const body = buildCheckoutResponseBody({
      keyId,
      attempt: {
        id: attempt.id,
        bookingId: attempt.bookingId,
        providerOrderId: attempt.providerOrderId,
        amountMinor: attempt.amountMinor,
        currencyCode: attempt.currencyCode,
        status: attempt.status,
      },
    });
    const saved = await saveIdempotencyOutcome(tx, claimId, 200, body);
    return { action: 'RETURN', result: saved };
  }

  if (attempt.status === 'ORDER_CREATION_UNCERTAIN') {
    return { action: 'RECONCILE', claimId, attempt };
  }

  // CREATING_ORDER
  const ageMs = Date.now() - attempt.updatedAt.getTime();
  if (ageMs >= staleThresholdMs) {
    return { action: 'RECONCILE', claimId, attempt };
  }

  return {
    action: 'RETURN',
    result: {
      status: 409,
      body: {
        error: 'PAYMENT_ORDER_IN_PROGRESS',
        message: 'Payment order creation is currently in progress. Please wait and retry.',
        paymentAttempt: {
          id: attempt.id,
          bookingId: attempt.bookingId,
          status: attempt.status,
        },
      },
    },
  };
}

/**
 * Persists a validated providerOrderId (ORDER_CREATED) and rechecks hold validity.
 * Canonical lock order:
 *   1. idempotency_keys (FOR UPDATE)
 *   2. bookings (FOR UPDATE)
 *   3. payment_attempts (FOR UPDATE)
 *   4. show_seats (ORDER BY id ASC FOR UPDATE)
 */
async function finalizeMatchedProviderOrder(params: {
  userId: string;
  bookingId: string;
  claimId: string;
  attemptId: string;
  order: RazorpayOrder;
  keyId: string;
  successStatus: number;
}): Promise<PaymentOrderOperationResult> {
  return prisma.$transaction(async (tx) => {
    // 1. Idempotency claim lock
    await tx.$queryRaw`
      SELECT id FROM idempotency_keys
      WHERE id = ${params.claimId}::uuid
      FOR UPDATE
    `;

    // 2. Booking row lock
    const bookingCheck = await lockAndValidateBooking(tx, {
      userId: params.userId,
      bookingId: params.bookingId,
    });

    // 3. PaymentAttempt row lock & update (persisted even if hold expired for audit/refund)
    await tx.$queryRaw`
      SELECT id FROM payment_attempts
      WHERE id = ${params.attemptId}::uuid
      FOR UPDATE
    `;

    const updatedAttempt = await tx.paymentAttempt.update({
      where: { id: params.attemptId },
      data: {
        providerOrderId: params.order.id,
        status: 'ORDER_CREATED',
        failureCode: null,
        failureDescription: null,
      },
      select: {
        id: true,
        bookingId: true,
        providerOrderId: true,
        amountMinor: true,
        currencyCode: true,
        status: true,
      },
    });

    if (!bookingCheck.ok) {
      return saveIdempotencyOutcome(tx, params.claimId, bookingCheck.status, bookingCheck.body);
    }

    // 4. PaymentTransaction lock check before returning checkout details
    const progressedTx = await lockProgressedTransactionForAttempt(tx, updatedAttempt.id);
    if (progressedTx) {
      return saveIdempotencyOutcome(tx, params.claimId, 409, {
        error: 'PAYMENT_ATTEMPT_ALREADY_PROGRESSED',
        message: `Order already has a payment transaction in status ${progressedTx.status}.`,
        paymentAttempt: {
          id: updatedAttempt.id,
          bookingId: updatedAttempt.bookingId,
          status: updatedAttempt.status,
        },
        paymentTransaction: {
          id: progressedTx.id,
          status: progressedTx.status,
        },
      });
    }

    // 5. ShowSeat rows lock (sorted by id ASC)
    const seatCheck = await lockAndValidateSeatsAndShowtime(tx, {
      booking: bookingCheck.booking,
      markExpiredIfInvalid: true,
    });

    if (!seatCheck.ok) {
      return saveIdempotencyOutcome(tx, params.claimId, seatCheck.status, seatCheck.body);
    }

    const body = buildCheckoutResponseBody({
      keyId: params.keyId,
      attempt: {
        id: updatedAttempt.id,
        bookingId: updatedAttempt.bookingId,
        providerOrderId: updatedAttempt.providerOrderId!,
        amountMinor: updatedAttempt.amountMinor,
        currencyCode: updatedAttempt.currencyCode,
        status: updatedAttempt.status,
      },
    });

    return saveIdempotencyOutcome(tx, params.claimId, params.successStatus, body);
  });
}

/**
 * Single-row update on payment_attempts only.
 * Intentionally takes only one lock, so it cannot invert any multi-table lock order.
 */
async function markAttemptUncertain(
  attemptId: string,
  failureCode: string,
  failureDescription: string,
): Promise<void> {
  await prisma.paymentAttempt.updateMany({
    where: {
      id: attemptId,
      status: { in: ['CREATING_ORDER', 'ORDER_CREATION_UNCERTAIN'] },
    },
    data: {
      status: 'ORDER_CREATION_UNCERTAIN',
      failureCode,
      failureDescription,
    },
  });
}

/**
 * Persists a definitive FAILED payment attempt using canonical lock order:
 *   1. idempotency_keys (FOR UPDATE)
 *   2. bookings (FOR UPDATE)
 *   3. payment_attempts (FOR UPDATE)
 */
async function markAttemptFailed(params: {
  claimId: string;
  bookingId: string;
  attemptId: string;
  failureCode: string;
  failureDescription: string;
}): Promise<PaymentOrderOperationResult> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT id FROM idempotency_keys
      WHERE id = ${params.claimId}::uuid
      FOR UPDATE
    `;
    await tx.$queryRaw`
      SELECT id FROM bookings
      WHERE id = ${params.bookingId}::uuid
      FOR UPDATE
    `;
    await tx.$queryRaw`
      SELECT id FROM payment_attempts
      WHERE id = ${params.attemptId}::uuid
      FOR UPDATE
    `;

    const failed = await tx.paymentAttempt.update({
      where: { id: params.attemptId },
      data: {
        status: 'FAILED',
        failureCode: params.failureCode,
        failureDescription: params.failureDescription,
      },
      select: {
        id: true,
        bookingId: true,
        status: true,
        failureCode: true,
        failureDescription: true,
      },
    });

    return saveIdempotencyOutcome(tx, params.claimId, 422, buildFailedAttemptBody(failed));
  });
}

/**
 * Reconciles an uncertain/stale payment attempt by querying Razorpay orders by receipt.
 * Never creates a second Razorpay order blindly.
 */
async function reconcileOrderByReceipt(params: {
  client: RazorpayClient;
  keyId: string;
  userId: string;
  bookingId: string;
  claimId: string;
  attempt: AttemptSnapshot;
}): Promise<PaymentOrderOperationResult> {
  let candidateOrders: RazorpayOrder[];
  try {
    candidateOrders = await params.client.fetchOrdersByReceipt(params.attempt.id);
  } catch {
    await markAttemptUncertain(
      params.attempt.id,
      'RECONCILIATION_FAILED',
      'Unable to confirm whether the payment order was created. Retry with the same Idempotency-Key.',
    );
    return {
      status: 503,
      body: {
        error: 'PAYMENT_ORDER_UNCERTAIN',
        message:
          'Unable to verify payment order creation right now. Retry with the same Idempotency-Key.',
        paymentAttempt: {
          id: params.attempt.id,
          bookingId: params.bookingId,
          status: 'ORDER_CREATION_UNCERTAIN',
        },
      },
    };
  }

  const matchingOrders = candidateOrders.filter((order) =>
    orderMatchesAttempt(order, params.attempt),
  );

  if (matchingOrders.length === 1) {
    return finalizeMatchedProviderOrder({
      userId: params.userId,
      bookingId: params.bookingId,
      claimId: params.claimId,
      attemptId: params.attempt.id,
      order: matchingOrders[0],
      keyId: params.keyId,
      successStatus: 200,
    });
  }

  if (matchingOrders.length > 1) {
    await markAttemptUncertain(
      params.attempt.id,
      'MULTIPLE_MATCHING_ORDERS',
      'Multiple provider orders matched this receipt. Manual reconciliation is required.',
    );
    return {
      status: 409,
      body: {
        error: 'PAYMENT_ORDER_AMBIGUOUS',
        message:
          'Multiple provider orders matched this payment attempt. Manual reconciliation is required.',
        paymentAttempt: {
          id: params.attempt.id,
          bookingId: params.bookingId,
          status: 'ORDER_CREATION_UNCERTAIN',
        },
      },
    };
  }

  // Zero matching orders does NOT prove the original create request failed
  // because receipt search may be eventually consistent.
  await markAttemptUncertain(
    params.attempt.id,
    'ORDER_OUTCOME_UNCERTAIN',
    'Order outcome is still uncertain; no matching provider order was found yet.',
  );
  return {
    status: 503,
    body: {
      error: 'PAYMENT_ORDER_UNCERTAIN',
      message:
        'Order creation outcome is still uncertain. Retry later with the same Idempotency-Key to reconcile.',
      paymentAttempt: {
        id: params.attempt.id,
        bookingId: params.bookingId,
        status: 'ORDER_CREATION_UNCERTAIN',
      },
    },
  };
}

function resolveClientAndKey(params: {
  client?: RazorpayClient;
  keyId?: string;
}): { client: RazorpayClient; keyId: string } {
  if (params.client && params.keyId) {
    return { client: params.client, keyId: params.keyId };
  }

  try {
    const config = getRazorpayApiConfig();
    const client =
      params.client ?? createRazorpayClient({ keyId: config.keyId, keySecret: config.keySecret });
    return { client, keyId: params.keyId ?? config.keyId };
  } catch (error) {
    if (error instanceof RazorpayConfigError) {
      throw new AppError(500, error.code, error.message);
    }
    throw error;
  }
}

/**
 * Creates a Razorpay Order for an active PENDING_HOLD booking using a strict
 * three-phase design so PostgreSQL locks are never held during network calls.
 *
 * Enforces at most ONE active (non-FAILED) PaymentAttempt per booking, both
 * under the booking row lock and via the PostgreSQL partial unique index
 * `payment_attempts_one_active_per_booking`.
 *
 * Canonical lock hierarchy across all transactions:
 *   1. idempotency_keys claim
 *   2. bookings row (FOR UPDATE)
 *   3. payment_attempts row (FOR UPDATE)
 *   4. payment_transactions row(s) (FOR UPDATE)
 *   5. show_seats rows (ORDER BY id ASC FOR UPDATE)
 */
export async function createOrReconcilePaymentOrder(params: {
  userId: string;
  bookingId: string;
  idempotencyKey: string;
  client?: RazorpayClient;
  keyId?: string;
  staleCreatingOrderMs?: number;
}): Promise<PaymentOrderOperationResult> {
  const { userId, bookingId, idempotencyKey } = params;
  const staleThresholdMs = params.staleCreatingOrderMs ?? STALE_CREATING_ORDER_MS;

  // Validate provider credentials BEFORE creating any local PaymentAttempt row.
  const { client, keyId } = resolveClientAndKey({
    client: params.client,
    keyId: params.keyId,
  });

  const requestHash = hashCanonical({ bookingId });

  type PhaseAResult =
    | { action: 'RETURN'; result: PaymentOrderOperationResult }
    | { action: 'CREATE_REMOTE'; claimId: string; attempt: AttemptSnapshot }
    | { action: 'RECONCILE'; claimId: string; attempt: AttemptSnapshot };

  // Phase A: Claim idempotency, lock booking, inspect active attempts, validate seats,
  // persist CREATING_ORDER attempt, and COMMIT before any external HTTP call.
  const phaseA = await prisma.$transaction<PhaseAResult>(async (tx) => {
    const newClaimId = crypto.randomUUID();

    // Lock step 1: Atomic idempotency claim
    const claimedRows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO idempotency_keys (id, user_id, scope, idempotency_key, request_hash)
      VALUES (
        ${newClaimId}::uuid,
        ${userId}::uuid,
        'PAYMENT_ORDER_CREATE'::"IdempotencyScope",
        ${idempotencyKey},
        ${requestHash}
      )
      ON CONFLICT (user_id, scope, idempotency_key) DO NOTHING
      RETURNING id
    `;

    if (claimedRows.length === 0) {
      const existingRows = await tx.$queryRaw<ExistingIdempotencyRow[]>`
        SELECT id, request_hash, response_status, response_body
        FROM idempotency_keys
        WHERE user_id = ${userId}::uuid
          AND scope = 'PAYMENT_ORDER_CREATE'::"IdempotencyScope"
          AND idempotency_key = ${idempotencyKey}
        FOR SHARE
      `;

      const existing = existingRows[0];
      if (!existing) {
        return {
          action: 'RETURN',
          result: {
            status: 409,
            body: {
              error: 'IDEMPOTENCY_KEY_IN_PROGRESS',
              message: 'A request with this Idempotency-Key is currently in progress.',
            },
          },
        };
      }

      if (existing.request_hash !== requestHash) {
        return {
          action: 'RETURN',
          result: {
            status: 409,
            body: {
              error: 'IDEMPOTENCY_KEY_CONFLICT',
              message: 'This Idempotency-Key was already used with a different request.',
            },
          },
        };
      }

      // Lock step 2: Booking row (FOR UPDATE) before payment_attempts
      const bookingCheck = await lockAndValidateBooking(tx, { userId, bookingId });

      // Lock step 3: PaymentAttempt row associated with this idempotency key
      const keyedAttemptRows = await tx.$queryRaw<LockedPaymentAttemptRow[]>`
        SELECT
          id,
          booking_id,
          idempotency_key,
          provider_order_id,
          amount_minor,
          currency_code,
          status,
          failure_code,
          failure_description,
          updated_at
        FROM payment_attempts
        WHERE booking_id = ${bookingId}::uuid
          AND idempotency_key = ${idempotencyKey}
        FOR UPDATE
      `;
      const keyedAttempt = keyedAttemptRows[0] ? mapAttemptRow(keyedAttemptRows[0]) : null;

      if (keyedAttempt) {
        if (keyedAttempt.status === 'FAILED') {
          return {
            action: 'RETURN',
            result: {
              status: 422,
              body: buildFailedAttemptBody(keyedAttempt),
            },
          };
        }

        if (!bookingCheck.ok) {
          return {
            action: 'RETURN',
            result: { status: bookingCheck.status, body: bookingCheck.body },
          };
        }

        return resolveExistingActiveAttempt(tx, {
          claimId: existing.id,
          booking: bookingCheck.booking,
          attempt: keyedAttempt,
          keyId,
          staleThresholdMs,
        });
      }

      // No attempt for this key directly (e.g., this key reused an existing active attempt
      // or failed earlier validation). Replay saved outcome if available.
      if (existing.response_status !== null) {
        return {
          action: 'RETURN',
          result: {
            status: existing.response_status,
            body: (existing.response_body ?? {}) as Record<string, unknown>,
          },
        };
      }

      return {
        action: 'RETURN',
        result: {
          status: 409,
          body: {
            error: 'IDEMPOTENCY_KEY_IN_PROGRESS',
            message: 'A request with this Idempotency-Key is currently in progress.',
          },
        },
      };
    }

    const claimId = claimedRows[0].id;

    // Lock step 2: Booking row (FOR UPDATE)
    const bookingCheck = await lockAndValidateBooking(tx, { userId, bookingId });
    if (!bookingCheck.ok) {
      const saved = await saveIdempotencyOutcome(tx, claimId, bookingCheck.status, bookingCheck.body);
      return { action: 'RETURN', result: saved };
    }

    // Lock step 3: Inspect any active (non-FAILED) PaymentAttempt for this booking
    const activeAttempt = await lockActivePaymentAttemptForBooking(tx, bookingCheck.booking.id);
    if (activeAttempt) {
      return resolveExistingActiveAttempt(tx, {
        claimId,
        booking: bookingCheck.booking,
        attempt: activeAttempt,
        keyId,
        staleThresholdMs,
      });
    }

    // Lock step 4: ShowSeat rows (sorted by id ASC FOR UPDATE)
    const seatCheck = await lockAndValidateSeatsAndShowtime(tx, {
      booking: bookingCheck.booking,
      markExpiredIfInvalid: true,
    });
    if (!seatCheck.ok) {
      const saved = await saveIdempotencyOutcome(tx, claimId, seatCheck.status, seatCheck.body);
      return { action: 'RETURN', result: saved };
    }

    const attempt = await tx.paymentAttempt.create({
      data: {
        bookingId: bookingCheck.booking.id,
        provider: 'RAZORPAY',
        idempotencyKey,
        amountMinor: bookingCheck.booking.total_minor,
        currencyCode: bookingCheck.booking.currency_code,
        status: 'CREATING_ORDER',
      },
      select: {
        id: true,
        bookingId: true,
        idempotencyKey: true,
        providerOrderId: true,
        amountMinor: true,
        currencyCode: true,
        status: true,
        failureCode: true,
        failureDescription: true,
        updatedAt: true,
      },
    });

    return { action: 'CREATE_REMOTE', claimId, attempt };
  });

  if (phaseA.action === 'RETURN') {
    return phaseA.result;
  }

  if (phaseA.action === 'RECONCILE') {
    return reconcileOrderByReceipt({
      client,
      keyId,
      userId,
      bookingId,
      claimId: phaseA.claimId,
      attempt: phaseA.attempt,
    });
  }

  // Phase B: External Razorpay API call OUTSIDE any PostgreSQL transaction.
  let createdOrder: RazorpayOrder;
  try {
    createdOrder = await client.createOrder({
      amountMinor: phaseA.attempt.amountMinor,
      currencyCode: phaseA.attempt.currencyCode,
      receipt: phaseA.attempt.id,
      notes: {
        bookingId: phaseA.attempt.bookingId,
      },
    });
  } catch (error) {
    if (error instanceof RazorpayProviderError && !error.isUncertain) {
      const failureCode = error.providerCode ?? `HTTP_${error.statusCode}`;
      const failureDescription =
        error.providerDescription ?? 'Payment provider rejected order creation.';

      return markAttemptFailed({
        claimId: phaseA.claimId,
        bookingId: phaseA.attempt.bookingId,
        attemptId: phaseA.attempt.id,
        failureCode,
        failureDescription,
      });
    }

    let failureCode = 'ORDER_OUTCOME_UNCERTAIN';
    let failureDescription = 'Payment order creation outcome was uncertain.';
    if (error instanceof RazorpayNetworkError) {
      failureCode = error.kind;
      failureDescription = error.message;
    } else if (error instanceof RazorpayMalformedResponseError) {
      failureCode = error.kind;
      failureDescription = error.message;
    } else if (error instanceof RazorpayProviderError) {
      failureCode = error.providerCode ?? `HTTP_${error.statusCode}`;
      failureDescription = error.providerDescription ?? error.message;
    }

    await markAttemptUncertain(phaseA.attempt.id, failureCode, failureDescription);

    return reconcileOrderByReceipt({
      client,
      keyId,
      userId,
      bookingId,
      claimId: phaseA.claimId,
      attempt: phaseA.attempt,
    });
  }

  if (!orderMatchesAttempt(createdOrder, phaseA.attempt)) {
    await markAttemptUncertain(
      phaseA.attempt.id,
      'PROVIDER_ORDER_MISMATCH',
      'Provider returned an order that did not match the expected amount, currency, or receipt.',
    );
    return {
      status: 502,
      body: {
        error: 'PAYMENT_ORDER_MISMATCH',
        message: 'Provider order response did not match the booking details.',
        paymentAttempt: {
          id: phaseA.attempt.id,
          bookingId: phaseA.attempt.bookingId,
          status: 'ORDER_CREATION_UNCERTAIN',
        },
      },
    };
  }

  return finalizeMatchedProviderOrder({
    userId,
    bookingId,
    claimId: phaseA.claimId,
    attemptId: phaseA.attempt.id,
    order: createdOrder,
    keyId,
    successStatus: 201,
  });
}
