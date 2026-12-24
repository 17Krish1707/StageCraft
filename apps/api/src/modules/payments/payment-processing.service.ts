import crypto from 'node:crypto';
import { prisma } from '../../config/prisma.js';
import type {
  BookingStatus,
  PaymentOrderStatus,
  PaymentTransactionStatus,
  Prisma,
  RefundStatus,
  ShowSeatStatus,
} from '../../generated/prisma/client.js';
import { AppError } from '../../shared/errors.js';
import type { RazorpayPayment } from './razorpay.client.js';

interface LockedBookingRow {
  id: string;
  user_id: string;
  showtime_id: string;
  status: BookingStatus;
  total_minor: number;
  currency_code: string;
  expires_at: Date;
  confirmed_at: Date | null;
  db_now: Date;
}

interface LockedAttemptRow {
  id: string;
  booking_id: string;
  provider_order_id: string | null;
  amount_minor: number;
  currency_code: string;
  status: PaymentOrderStatus;
}

interface LockedTransactionRow {
  id: string;
  payment_attempt_id: string;
  provider_payment_id: string;
  amount_minor: number;
  currency_code: string;
  status: PaymentTransactionStatus;
  captured_at: Date | null;
  created_at: Date;
}

interface LockedShowSeatRow {
  id: string;
  seat_id: string;
  status: ShowSeatStatus;
  current_booking_id: string | null;
  hold_expires_at: Date | null;
  db_now: Date;
}

interface ExistingRefundRow {
  id: string;
  amount_minor: number;
  currency_code: string;
  reason: string;
  status: RefundStatus;
}

export interface PaymentProcessingResult {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Validates that the provider's status and captured flag agree and maps
 * strictly to our supported PaymentTransactionStatus enum without inventing states.
 */
function mapProviderPaymentStatus(
  payment: RazorpayPayment,
):
  | { ok: true; status: PaymentTransactionStatus }
  | { ok: false; statusCode: number; error: string; message: string } {
  if (payment.status === 'captured') {
    if (payment.captured !== true) {
      return {
        ok: false,
        statusCode: 409,
        error: 'PAYMENT_STATUS_INCONSISTENT',
        message: 'Provider reported status "captured" without captured=true.',
      };
    }
    return { ok: true, status: 'CAPTURED' };
  }

  if (payment.status === 'authorized') {
    if (payment.captured === true) {
      return {
        ok: false,
        statusCode: 409,
        error: 'PAYMENT_STATUS_INCONSISTENT',
        message: 'Provider reported status "authorized" with captured=true.',
      };
    }
    return { ok: true, status: 'AUTHORIZED' };
  }

  if (payment.status === 'failed') {
    if (payment.captured === true) {
      return {
        ok: false,
        statusCode: 409,
        error: 'PAYMENT_STATUS_INCONSISTENT',
        message: 'Provider reported status "failed" with captured=true.',
      };
    }
    return { ok: true, status: 'FAILED' };
  }

  // 'created', 'refunded', or any future provider status is not auto-confirmed.
  return {
    ok: false,
    statusCode: 409,
    error: 'UNSUPPORTED_PAYMENT_STATUS',
    message: `Provider payment status "${payment.status}" cannot be mapped automatically.`,
  };
}

/**
 * Creates a durable Refund record while verifying under the PaymentTransaction
 * lock that cumulative non-FAILED refunds never exceed the captured amount.
 */
export async function createRefundRecordForTransaction(
  tx: Prisma.TransactionClient,
  params: {
    paymentTransactionId: string;
    amountMinor: number;
    currencyCode: string;
    reason: string;
    idempotencyKey: string;
  },
): Promise<ExistingRefundRow> {
  if (params.amountMinor <= 0) {
    throw new AppError(400, 'INVALID_REFUND_AMOUNT', 'Refund amount must be positive.');
  }

  // Caller may already hold this lock; re-locking in the same tx is a safe no-op.
  const txRows = await tx.$queryRaw<
    Array<{ id: string; amount_minor: number; currency_code: string; status: PaymentTransactionStatus }>
  >`
    SELECT id, amount_minor, currency_code, status
    FROM payment_transactions
    WHERE id = ${params.paymentTransactionId}::uuid
    FOR UPDATE
  `;

  const paymentTx = txRows[0];
  if (!paymentTx) {
    throw new AppError(404, 'PAYMENT_TRANSACTION_NOT_FOUND', 'Payment transaction not found.');
  }

  if (paymentTx.status !== 'CAPTURED') {
    throw new AppError(
      409,
      'PAYMENT_NOT_CAPTURED',
      'Refunds can only be created for captured payments.',
    );
  }

  if (paymentTx.currency_code !== params.currencyCode) {
    throw new AppError(
      400,
      'REFUND_CURRENCY_MISMATCH',
      'Refund currency must match the captured payment currency.',
    );
  }

  // Idempotent return if this exact refund request already exists.
  const existingByKey = await tx.$queryRaw<ExistingRefundRow[]>`
    SELECT id, amount_minor, currency_code, reason, status
    FROM refunds
    WHERE idempotency_key = ${params.idempotencyKey}
    LIMIT 1
  `;
  if (existingByKey[0]) {
    return existingByKey[0];
  }

  const sumRows = await tx.$queryRaw<Array<{ total_refunded: bigint | number | string }>>`
    SELECT COALESCE(SUM(amount_minor), 0) AS total_refunded
    FROM refunds
    WHERE payment_transaction_id = ${params.paymentTransactionId}::uuid
      AND status <> 'FAILED'::"RefundStatus"
  `;
  const alreadyRefundedMinor = Number(sumRows[0]?.total_refunded ?? 0);

  if (alreadyRefundedMinor + params.amountMinor > paymentTx.amount_minor) {
    throw new AppError(
      409,
      'REFUND_EXCEEDS_CAPTURED_AMOUNT',
      'Total refund amount cannot exceed the captured payment amount.',
    );
  }

  const newRefundId = crypto.randomUUID();
  const inserted = await tx.$queryRaw<ExistingRefundRow[]>`
    INSERT INTO refunds (
      id,
      payment_transaction_id,
      idempotency_key,
      amount_minor,
      currency_code,
      reason,
      status,
      updated_at
    )
    VALUES (
      ${newRefundId}::uuid,
      ${params.paymentTransactionId}::uuid,
      ${params.idempotencyKey},
      ${params.amountMinor},
      ${params.currencyCode},
      ${params.reason},
      'PENDING'::"RefundStatus",
      clock_timestamp()
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id, amount_minor, currency_code, reason, status
  `;

  if (inserted[0]) {
    return inserted[0];
  }

  const replay = await tx.$queryRaw<ExistingRefundRow[]>`
    SELECT id, amount_minor, currency_code, reason, status
    FROM refunds
    WHERE idempotency_key = ${params.idempotencyKey}
    LIMIT 1
  `;
  return replay[0];
}

function buildBookingSummary(booking: {
  id: string;
  status: BookingStatus;
  total_minor: number;
  currency_code: string;
  confirmed_at: Date | null;
}) {
  return {
    id: booking.id,
    status: booking.status,
    totalMinor: booking.total_minor,
    currencyCode: booking.currency_code,
    confirmedAt: booking.confirmed_at ? booking.confirmed_at.toISOString() : null,
  };
}

function buildTransactionSummary(txRow: {
  id: string;
  provider_payment_id: string;
  amount_minor: number;
  currency_code: string;
  status: PaymentTransactionStatus;
  captured_at: Date | null;
}) {
  return {
    id: txRow.id,
    providerPaymentId: txRow.provider_payment_id,
    amountMinor: txRow.amount_minor,
    currencyCode: txRow.currency_code,
    status: txRow.status,
    capturedAt: txRow.captured_at ? txRow.captured_at.toISOString() : null,
  };
}

/**
 * Reusable core payment-processing state machine (independent of Express routes).
 * Designed to be called by BOTH Checkout verification and future Razorpay webhooks.
 *
 * Canonical lock hierarchy inside the transaction:
 *   1. Webhook/idempotency claim (owned by caller if `tx` is provided)
 *   2. bookings row (FOR UPDATE)
 *   3. payment_attempts row (FOR UPDATE)
 *   4. payment_transactions row (FOR UPDATE)
 *   5. show_seats rows (ORDER BY id ASC FOR UPDATE, only when confirming PENDING_HOLD)
 */
export async function processVerifiedProviderPayment(params: {
  tx?: Prisma.TransactionClient;
  bookingId: string;
  paymentAttemptId: string;
  expectedOrderId: string;
  providerPayment: RazorpayPayment;
}): Promise<PaymentProcessingResult> {
  const execute = async (tx: Prisma.TransactionClient): Promise<PaymentProcessingResult> => {
    const { bookingId, paymentAttemptId, expectedOrderId, providerPayment } = params;

    // Step 2: Lock booking row FIRST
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
        clock_timestamp() AS db_now
      FROM bookings
      WHERE id = ${bookingId}::uuid
      FOR UPDATE
    `;
    const booking = bookingRows[0];
    if (!booking) {
      return {
        status: 404,
        body: { error: 'BOOKING_NOT_FOUND', message: 'Booking not found.' },
      };
    }

    // Step 3: Lock PaymentAttempt row
    const attemptRows = await tx.$queryRaw<LockedAttemptRow[]>`
      SELECT
        id,
        booking_id,
        provider_order_id,
        amount_minor,
        currency_code,
        status
      FROM payment_attempts
      WHERE id = ${paymentAttemptId}::uuid
      FOR UPDATE
    `;
    const attempt = attemptRows[0];
    if (!attempt || attempt.booking_id !== booking.id) {
      return {
        status: 404,
        body: { error: 'PAYMENT_ATTEMPT_NOT_FOUND', message: 'Payment order not found.' },
      };
    }

    if (!attempt.provider_order_id || attempt.provider_order_id !== expectedOrderId) {
      return {
        status: 400,
        body: {
          error: 'PAYMENT_ORDER_MISMATCH',
          message: 'Order ID does not match the stored payment order.',
        },
      };
    }

    if (providerPayment.order_id !== attempt.provider_order_id) {
      return {
        status: 400,
        body: {
          error: 'PROVIDER_ORDER_MISMATCH',
          message: 'Provider payment does not belong to the expected order.',
        },
      };
    }

    if (providerPayment.amount !== attempt.amount_minor) {
      return {
        status: 400,
        body: {
          error: 'PAYMENT_AMOUNT_MISMATCH',
          message: 'Provider payment amount does not match the booking amount.',
        },
      };
    }

    if (providerPayment.currency !== attempt.currency_code) {
      return {
        status: 400,
        body: {
          error: 'PAYMENT_CURRENCY_MISMATCH',
          message: 'Provider payment currency does not match the booking currency.',
        },
      };
    }

    const mappedStatus = mapProviderPaymentStatus(providerPayment);
    if (!mappedStatus.ok) {
      return {
        status: mappedStatus.statusCode,
        body: {
          error: mappedStatus.error,
          message: mappedStatus.message,
        },
      };
    }

    const targetStatus = mappedStatus.status;

    // Step 4: Upsert & lock PaymentTransaction by unique providerPaymentId
    const newTxId = crypto.randomUUID();
    await tx.$queryRaw`
      INSERT INTO payment_transactions (
        id,
        payment_attempt_id,
        provider_payment_id,
        amount_minor,
        currency_code,
        status,
        failure_code,
        failure_description,
        captured_at,
        updated_at
      )
      VALUES (
        ${newTxId}::uuid,
        ${attempt.id}::uuid,
        ${providerPayment.id},
        ${providerPayment.amount},
        ${providerPayment.currency},
        ${targetStatus}::"PaymentTransactionStatus",
        ${providerPayment.error_code ?? null},
        ${providerPayment.error_description ?? null},
        CASE WHEN ${targetStatus}::"PaymentTransactionStatus" = 'CAPTURED'::"PaymentTransactionStatus"
             THEN clock_timestamp()
             ELSE NULL
        END,
        clock_timestamp()
      )
      ON CONFLICT (provider_payment_id) DO NOTHING
    `;

    const lockedTxRows = await tx.$queryRaw<LockedTransactionRow[]>`
      SELECT
        id,
        payment_attempt_id,
        provider_payment_id,
        amount_minor,
        currency_code,
        status,
        captured_at,
        created_at
      FROM payment_transactions
      WHERE provider_payment_id = ${providerPayment.id}
      FOR UPDATE
    `;
    let paymentTx = lockedTxRows[0];

    if (paymentTx.payment_attempt_id !== attempt.id) {
      return {
        status: 409,
        body: {
          error: 'PAYMENT_ID_OWNERSHIP_CONFLICT',
          message: 'This provider payment ID is already associated with a different order.',
        },
      };
    }

    // Apply monotonic state transitions (CAPTURED is terminal and never regresses).
    if (paymentTx.status !== 'CAPTURED' && paymentTx.status !== targetStatus) {
      const updatedRows = await tx.$queryRaw<LockedTransactionRow[]>`
        UPDATE payment_transactions
        SET
          status = ${targetStatus}::"PaymentTransactionStatus",
          failure_code = CASE
            WHEN ${targetStatus}::"PaymentTransactionStatus" = 'FAILED'::"PaymentTransactionStatus"
            THEN ${providerPayment.error_code ?? null}
            ELSE NULL
          END,
          failure_description = CASE
            WHEN ${targetStatus}::"PaymentTransactionStatus" = 'FAILED'::"PaymentTransactionStatus"
            THEN ${providerPayment.error_description ?? null}
            ELSE NULL
          END,
          captured_at = CASE
            WHEN ${targetStatus}::"PaymentTransactionStatus" = 'CAPTURED'::"PaymentTransactionStatus"
            THEN COALESCE(captured_at, clock_timestamp())
            ELSE captured_at
          END,
          updated_at = clock_timestamp()
        WHERE id = ${paymentTx.id}::uuid
        RETURNING
          id,
          payment_attempt_id,
          provider_payment_id,
          amount_minor,
          currency_code,
          status,
          captured_at,
          created_at
      `;
      paymentTx = updatedRows[0];
    }

    // Case F: FAILED payment — keep parent PaymentAttempt order-level status unchanged.
    if (paymentTx.status === 'FAILED') {
      return {
        status: 402,
        body: {
          outcome: 'PAYMENT_FAILED',
          message:
            providerPayment.error_description ??
            'Payment failed. You can retry on the same order while your hold remains active.',
          booking: buildBookingSummary(booking),
          paymentTransaction: buildTransactionSummary(paymentTx),
        },
      };
    }

    // Case E: AUTHORIZED payment — never confirm booking yet.
    if (paymentTx.status === 'AUTHORIZED') {
      return {
        status: 202,
        body: {
          outcome: 'PAYMENT_PENDING_CAPTURE',
          message: 'Payment is authorized and awaiting capture before booking confirmation.',
          booking: buildBookingSummary(booking),
          paymentTransaction: buildTransactionSummary(paymentTx),
        },
      };
    }

    // From here on, paymentTx.status is CAPTURED.

    // Case B & C: Booking is already CONFIRMED.
    if (booking.status === 'CONFIRMED') {
      // Check if this payment already has a durable refund record (idempotent replay of duplicate capture).
      const existingRefundRows = await tx.$queryRaw<ExistingRefundRow[]>`
        SELECT id, amount_minor, currency_code, reason, status
        FROM refunds
        WHERE payment_transaction_id = ${paymentTx.id}::uuid
        ORDER BY created_at ASC
        LIMIT 1
      `;
      if (existingRefundRows[0]) {
        return {
          status: 200,
          body: {
            outcome: 'DUPLICATE_CAPTURE_REFUND_PENDING',
            alreadyProcessed: true,
            booking: buildBookingSummary(booking),
            paymentTransaction: buildTransactionSummary(paymentTx),
            refund: {
              id: existingRefundRows[0].id,
              amountMinor: existingRefundRows[0].amount_minor,
              currencyCode: existingRefundRows[0].currency_code,
              reason: existingRefundRows[0].reason,
              status: existingRefundRows[0].status,
            },
          },
        };
      }

      // Check if another captured transaction already exists for this booking (genuine duplicate capture).
      const otherCaptured = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT pt.id
        FROM payment_transactions pt
        INNER JOIN payment_attempts pa ON pa.id = pt.payment_attempt_id
        WHERE pa.booking_id = ${booking.id}::uuid
          AND pt.status = 'CAPTURED'::"PaymentTransactionStatus"
          AND pt.id <> ${paymentTx.id}::uuid
        LIMIT 1
      `;

      if (otherCaptured.length > 0) {
        const refund = await createRefundRecordForTransaction(tx, {
          paymentTransactionId: paymentTx.id,
          amountMinor: paymentTx.amount_minor,
          currencyCode: paymentTx.currency_code,
          reason: 'DUPLICATE_CAPTURE',
          idempotencyKey: `auto-refund:${paymentTx.id}`,
        });

        return {
          status: 200,
          body: {
            outcome: 'DUPLICATE_CAPTURE_REFUND_PENDING',
            booking: buildBookingSummary(booking),
            paymentTransaction: buildTransactionSummary(paymentTx),
            refund: {
              id: refund.id,
              amountMinor: refund.amount_minor,
              currencyCode: refund.currency_code,
              reason: refund.reason,
              status: refund.status,
            },
          },
        };
      }

      // Case B: Same captured payment verified again on its confirmed booking -> idempotent no-op.
      return {
        status: 200,
        body: {
          outcome: 'ALREADY_CONFIRMED',
          alreadyProcessed: true,
          booking: buildBookingSummary(booking),
          paymentTransaction: buildTransactionSummary(paymentTx),
        },
      };
    }

    // Case D (already EXPIRED or CANCELLED): never alter seats, create durable refund.
    if (booking.status !== 'PENDING_HOLD') {
      const refund = await createRefundRecordForTransaction(tx, {
        paymentTransactionId: paymentTx.id,
        amountMinor: paymentTx.amount_minor,
        currencyCode: paymentTx.currency_code,
        reason: 'LATE_CAPTURE_HOLD_UNAVAILABLE',
        idempotencyKey: `auto-refund:${paymentTx.id}`,
      });

      return {
        status: 200,
        body: {
          outcome: 'LATE_CAPTURE_REFUND_PENDING',
          booking: buildBookingSummary(booking),
          paymentTransaction: buildTransactionSummary(paymentTx),
          refund: {
            id: refund.id,
            amountMinor: refund.amount_minor,
            currencyCode: refund.currency_code,
            reason: refund.reason,
            status: refund.status,
          },
        },
      };
    }

    // Step 5: Booking is PENDING_HOLD -> lock show_seats in sorted order (id ASC FOR UPDATE).
    const bookingItems = await tx.bookingItem.findMany({
      where: { bookingId: booking.id },
      select: { showSeatId: true },
    });
    const showSeatIds = bookingItems.map((i) => i.showSeatId).sort();

    let dbNow = booking.db_now;
    let canConfirm = showSeatIds.length > 0;

    if (showSeatIds.length > 0) {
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

      dbNow = lockedSeats[lockedSeats.length - 1].db_now;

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
        canConfirm = false;
      }
    }

    if (canConfirm) {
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
        canConfirm = false;
      }
    }

    // Case D (hold expired / seat reclaimed / showtime ineligible while PENDING_HOLD).
    if (!canConfirm) {
      const expiredRows = await tx.$queryRaw<
        Array<{
          id: string;
          status: BookingStatus;
          total_minor: number;
          currency_code: string;
          confirmed_at: Date | null;
        }>
      >`
        UPDATE bookings
        SET status = 'EXPIRED'::"BookingStatus"
        WHERE id = ${booking.id}::uuid
          AND status = 'PENDING_HOLD'::"BookingStatus"
        RETURNING id, status, total_minor, currency_code, confirmed_at
      `;

      const refund = await createRefundRecordForTransaction(tx, {
        paymentTransactionId: paymentTx.id,
        amountMinor: paymentTx.amount_minor,
        currencyCode: paymentTx.currency_code,
        reason: 'LATE_CAPTURE_HOLD_UNAVAILABLE',
        idempotencyKey: `auto-refund:${paymentTx.id}`,
      });

      return {
        status: 200,
        body: {
          outcome: 'LATE_CAPTURE_REFUND_PENDING',
          booking: buildBookingSummary(expiredRows[0] ?? booking),
          paymentTransaction: buildTransactionSummary(paymentTx),
          refund: {
            id: refund.id,
            amountMinor: refund.amount_minor,
            currencyCode: refund.currency_code,
            reason: refund.reason,
            status: refund.status,
          },
        },
      };
    }

    // Case A: Booking is still valid -> mark seats BOOKED and booking CONFIRMED atomically!
    await tx.$executeRaw`
      UPDATE show_seats
      SET
        status = 'BOOKED'::"ShowSeatStatus",
        hold_expires_at = NULL,
        version = version + 1
      WHERE id = ANY(${showSeatIds}::uuid[])
        AND status = 'HELD'::"ShowSeatStatus"
        AND current_booking_id = ${booking.id}::uuid
    `;

    const confirmedRows = await tx.$queryRaw<
      Array<{
        id: string;
        status: BookingStatus;
        total_minor: number;
        currency_code: string;
        confirmed_at: Date | null;
      }>
    >`
      UPDATE bookings
      SET
        status = 'CONFIRMED'::"BookingStatus",
        confirmed_at = ${dbNow}::timestamptz
      WHERE id = ${booking.id}::uuid
      RETURNING id, status, total_minor, currency_code, confirmed_at
    `;

    return {
      status: 200,
      body: {
        outcome: 'CONFIRMED',
        booking: buildBookingSummary(confirmedRows[0]),
        paymentTransaction: buildTransactionSummary(paymentTx),
      },
    };
  };

  if (params.tx) {
    return execute(params.tx);
  }

  return prisma.$transaction(execute);
}
