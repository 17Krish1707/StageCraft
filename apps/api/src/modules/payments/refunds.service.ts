import { prisma } from '../../config/prisma.js';
import type {
  PaymentTransactionStatus,
  RefundStatus,
} from '../../generated/prisma/client.js';
import { AppError } from '../../shared/errors.js';
import {
  createRazorpayClient,
  RazorpayMalformedResponseError,
  RazorpayNetworkError,
  RazorpayProviderError,
  type RazorpayClient,
  type RazorpayRefund,
} from './razorpay.client.js';
import { getRazorpayApiConfig, RazorpayConfigError } from './razorpay.config.js';

export interface RefundOperationResult {
  status: number;
  body: Record<string, unknown>;
}

interface RefundHierarchyIds {
  refundId: string;
  paymentTransactionId: string;
  paymentAttemptId: string;
  bookingId: string;
}

interface LockedRefundRow {
  id: string;
  payment_transaction_id: string;
  provider_refund_id: string | null;
  idempotency_key: string;
  amount_minor: number;
  currency_code: string;
  reason: string;
  status: RefundStatus;
  failure_message: string | null;
  processed_at: Date | null;
  updated_at: Date;
}

function resolveClient(client?: RazorpayClient): RazorpayClient {
  if (client) return client;

  try {
    const config = getRazorpayApiConfig();
    return createRazorpayClient({ keyId: config.keyId, keySecret: config.keySecret });
  } catch (error) {
    if (error instanceof RazorpayConfigError) {
      throw new AppError(500, error.code, error.message);
    }
    throw error;
  }
}

async function loadRefundHierarchy(refundId: string): Promise<RefundHierarchyIds | null> {
  const row = await prisma.refund.findUnique({
    where: { id: refundId },
    select: {
      id: true,
      paymentTransactionId: true,
      paymentTransaction: {
        select: {
          paymentAttemptId: true,
          paymentAttempt: {
            select: {
              bookingId: true,
            },
          },
        },
      },
    },
  });

  if (!row) return null;

  return {
    refundId: row.id,
    paymentTransactionId: row.paymentTransactionId,
    paymentAttemptId: row.paymentTransaction.paymentAttemptId,
    bookingId: row.paymentTransaction.paymentAttempt.bookingId,
  };
}

function mapProviderRefundStatus(status: RazorpayRefund['status']): RefundStatus {
  if (status === 'processed') return 'PROCESSED';
  if (status === 'failed') return 'FAILED';
  return 'PROCESSING';
}

function refundMatchesLocal(
  remote: RazorpayRefund,
  local: {
    id: string;
    providerRefundId: string | null;
    amountMinor: number;
    currencyCode: string;
  },
  expectedPaymentId: string,
): boolean {
  if (
    remote.payment_id !== expectedPaymentId ||
    remote.amount !== local.amountMinor ||
    remote.currency !== local.currencyCode
  ) {
    return false;
  }

  if (local.providerRefundId && remote.id === local.providerRefundId) {
    return true;
  }

  if (remote.receipt === local.id) {
    return true;
  }

  const noteId = remote.notes?.stagecraftRefundId;
  return typeof noteId === 'string' && noteId === local.id;
}

function buildRefundDto(row: LockedRefundRow) {
  return {
    id: row.id,
    paymentTransactionId: row.payment_transaction_id,
    providerRefundId: row.provider_refund_id,
    amountMinor: row.amount_minor,
    currencyCode: row.currency_code,
    reason: row.reason,
    status: row.status,
    failureMessage: row.failure_message,
    processedAt: row.processed_at ? row.processed_at.toISOString() : null,
  };
}

/**
 * Applies a validated provider refund status under canonical lock order:
 *   1. bookings (FOR UPDATE)
 *   2. payment_attempts (FOR UPDATE)
 *   3. payment_transactions (FOR UPDATE)
 *   4. refunds (FOR UPDATE)
 * Never changes PaymentTransaction.status (remains CAPTURED).
 */
async function persistMatchedProviderRefund(params: {
  hierarchy: RefundHierarchyIds;
  providerRefund: RazorpayRefund;
  expectedStatus?: RefundStatus;
  expectedUpdatedAt?: Date;
}): Promise<{ row: LockedRefundRow; updated: boolean }> {
  const nextStatus = mapProviderRefundStatus(params.providerRefund.status);

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${params.hierarchy.bookingId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${params.hierarchy.paymentAttemptId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payment_transactions WHERE id = ${params.hierarchy.paymentTransactionId}::uuid FOR UPDATE`;

    const currentRows = await tx.$queryRaw<LockedRefundRow[]>`
      SELECT
        id,
        payment_transaction_id,
        provider_refund_id,
        idempotency_key,
        amount_minor,
        currency_code,
        reason,
        status,
        failure_message,
        processed_at,
        updated_at
      FROM refunds
      WHERE id = ${params.hierarchy.refundId}::uuid
      FOR UPDATE
    `;
    const current = currentRows[0];

    // Never regress terminal states (PROCESSED / FAILED).
    if (current.status === 'PROCESSED' || current.status === 'FAILED') {
      return { row: current, updated: false };
    }

    // Optimistic concurrency check: refuse stale updates if another worker changed the row.
    if (
      (params.expectedStatus !== undefined && current.status !== params.expectedStatus) ||
      (params.expectedUpdatedAt !== undefined &&
        current.updated_at.getTime() !== params.expectedUpdatedAt.getTime())
    ) {
      return { row: current, updated: false };
    }

    const updated = await tx.$queryRaw<LockedRefundRow[]>`
      UPDATE refunds
      SET
        provider_refund_id = ${params.providerRefund.id},
        status = ${nextStatus}::"RefundStatus",
        failure_message = CASE
          WHEN ${nextStatus}::"RefundStatus" = 'FAILED'::"RefundStatus"
          THEN 'Provider reported refund failure.'
          ELSE NULL
        END,
        processed_at = CASE
          WHEN ${nextStatus}::"RefundStatus" = 'PROCESSED'::"RefundStatus"
          THEN COALESCE(processed_at, clock_timestamp())
          ELSE processed_at
        END,
        updated_at = clock_timestamp()
      WHERE id = ${params.hierarchy.refundId}::uuid
      RETURNING
        id,
        payment_transaction_id,
        provider_refund_id,
        idempotency_key,
        amount_minor,
        currency_code,
        reason,
        status,
        failure_message,
        processed_at,
        updated_at
    `;

    return { row: updated[0], updated: true };
  });
}

async function markRefundUncertain(
  refundId: string,
  failureMessage: string,
  expected?: { status: RefundStatus; updatedAt: Date },
): Promise<{ row: LockedRefundRow | null; updated: boolean }> {
  const rows = expected
    ? await prisma.$queryRaw<LockedRefundRow[]>`
        UPDATE refunds
        SET
          status = 'UNCERTAIN'::"RefundStatus",
          failure_message = ${failureMessage},
          updated_at = clock_timestamp()
        WHERE id = ${refundId}::uuid
          AND status = ${expected.status}::"RefundStatus"
          AND date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', ${expected.updatedAt}::timestamptz)
          AND status IN ('PENDING'::"RefundStatus", 'PROCESSING'::"RefundStatus", 'UNCERTAIN'::"RefundStatus")
        RETURNING
          id,
          payment_transaction_id,
          provider_refund_id,
          idempotency_key,
          amount_minor,
          currency_code,
          reason,
          status,
          failure_message,
          processed_at,
          updated_at
      `
    : await prisma.$queryRaw<LockedRefundRow[]>`
        UPDATE refunds
        SET
          status = 'UNCERTAIN'::"RefundStatus",
          failure_message = ${failureMessage},
          updated_at = clock_timestamp()
        WHERE id = ${refundId}::uuid
          AND status IN ('PENDING'::"RefundStatus", 'PROCESSING'::"RefundStatus", 'UNCERTAIN'::"RefundStatus")
        RETURNING
          id,
          payment_transaction_id,
          provider_refund_id,
          idempotency_key,
          amount_minor,
          currency_code,
          reason,
          status,
          failure_message,
          processed_at,
          updated_at
      `;

  if (rows[0]) {
    return { row: rows[0], updated: true };
  }

  const currentRows = await prisma.$queryRaw<LockedRefundRow[]>`
    SELECT
      id,
      payment_transaction_id,
      provider_refund_id,
      idempotency_key,
      amount_minor,
      currency_code,
      reason,
      status,
      failure_message,
      processed_at,
      updated_at
    FROM refunds
    WHERE id = ${refundId}::uuid
    LIMIT 1
  `;

  return { row: currentRows[0] ?? null, updated: false };
}

/**
 * Executes a single persisted PENDING Refund against Razorpay.
 *
 * Canonical lock order inside DB transactions:
 *   1. bookings (FOR UPDATE)
 *   2. payment_attempts (FOR UPDATE)
 *   3. payment_transactions (FOR UPDATE)
 *   4. refunds (FOR UPDATE)
 *
 * Claims PENDING -> PROCESSING and COMMITS before issuing the external HTTP call.
 * Never sends a provider call inside a database transaction.
 */
export async function executeRefund(params: {
  refundId: string;
  client?: RazorpayClient;
}): Promise<RefundOperationResult> {
  const providerClient = resolveClient(params.client);
  const hierarchy = await loadRefundHierarchy(params.refundId);

  if (!hierarchy) {
    return {
      status: 404,
      body: { error: 'REFUND_NOT_FOUND', message: 'Refund record not found.' },
    };
  }

  type ClaimResult =
    | { action: 'RETURN'; result: RefundOperationResult }
    | {
        action: 'EXECUTE_REMOTE';
        providerPaymentId: string;
        refund: LockedRefundRow;
      };

  // Phase A: Claim PENDING -> PROCESSING under canonical lock order, then COMMIT.
  const claim = await prisma.$transaction<ClaimResult>(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${hierarchy.bookingId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${hierarchy.paymentAttemptId}::uuid FOR UPDATE`;

    const txRows = await tx.$queryRaw<
      Array<{
        id: string;
        provider_payment_id: string;
        amount_minor: number;
        currency_code: string;
        status: PaymentTransactionStatus;
      }>
    >`
      SELECT id, provider_payment_id, amount_minor, currency_code, status
      FROM payment_transactions
      WHERE id = ${hierarchy.paymentTransactionId}::uuid
      FOR UPDATE
    `;
    const paymentTx = txRows[0];

    const refundRows = await tx.$queryRaw<LockedRefundRow[]>`
      SELECT
        id,
        payment_transaction_id,
        provider_refund_id,
        idempotency_key,
        amount_minor,
        currency_code,
        reason,
        status,
        failure_message,
        processed_at,
        updated_at
      FROM refunds
      WHERE id = ${hierarchy.refundId}::uuid
      FOR UPDATE
    `;
    const refund = refundRows[0];

    if (!refund) {
      return {
        action: 'RETURN',
        result: {
          status: 404,
          body: { error: 'REFUND_NOT_FOUND', message: 'Refund record not found.' },
        },
      };
    }

    if (refund.status === 'PROCESSED') {
      return {
        action: 'RETURN',
        result: {
          status: 200,
          body: { outcome: 'ALREADY_PROCESSED', refund: buildRefundDto(refund) },
        },
      };
    }

    if (refund.status === 'PROCESSING') {
      return {
        action: 'RETURN',
        result: {
          status: 409,
          body: {
            error: 'REFUND_IN_PROGRESS',
            message: 'Refund is already being processed or awaiting provider completion.',
            refund: buildRefundDto(refund),
          },
        },
      };
    }

    if (refund.status === 'UNCERTAIN') {
      return {
        action: 'RETURN',
        result: {
          status: 409,
          body: {
            error: 'REFUND_REQUIRES_RECONCILIATION',
            message:
              'Previous refund attempt had an uncertain outcome. Reconcile before retrying.',
            refund: buildRefundDto(refund),
          },
        },
      };
    }

    if (refund.status === 'FAILED') {
      return {
        action: 'RETURN',
        result: {
          status: 409,
          body: {
            error: 'REFUND_FAILED',
            message: 'Refund previously failed and cannot be re-executed blindly.',
            refund: buildRefundDto(refund),
          },
        },
      };
    }

    if (!paymentTx || paymentTx.status !== 'CAPTURED') {
      return {
        action: 'RETURN',
        result: {
          status: 409,
          body: {
            error: 'PAYMENT_NOT_CAPTURED',
            message: 'Refunds can only be executed for captured payments.',
          },
        },
      };
    }

    if (refund.amount_minor <= 0) {
      return {
        action: 'RETURN',
        result: {
          status: 400,
          body: {
            error: 'INVALID_REFUND_AMOUNT',
            message: 'Refund amount must be positive.',
          },
        },
      };
    }

    // Verify SUM(non-FAILED refunds including this PENDING one) <= captured payment amount.
    const sumRows = await tx.$queryRaw<Array<{ total_reserved: bigint | number | string }>>`
      SELECT COALESCE(SUM(amount_minor), 0) AS total_reserved
      FROM refunds
      WHERE payment_transaction_id = ${paymentTx.id}::uuid
        AND status <> 'FAILED'::"RefundStatus"
    `;
    const totalReservedMinor = Number(sumRows[0]?.total_reserved ?? 0);

    if (totalReservedMinor > paymentTx.amount_minor) {
      return {
        action: 'RETURN',
        result: {
          status: 409,
          body: {
            error: 'REFUND_EXCEEDS_CAPTURED_AMOUNT',
            message: 'Total reserved refunds exceed the captured payment amount.',
          },
        },
      };
    }

    const claimed = await tx.$queryRaw<LockedRefundRow[]>`
      UPDATE refunds
      SET status = 'PROCESSING'::"RefundStatus",
          updated_at = clock_timestamp()
      WHERE id = ${refund.id}::uuid
        AND status = 'PENDING'::"RefundStatus"
      RETURNING
        id,
        payment_transaction_id,
        provider_refund_id,
        idempotency_key,
        amount_minor,
        currency_code,
        reason,
        status,
        failure_message,
        processed_at,
        updated_at
    `;

    return {
      action: 'EXECUTE_REMOTE',
      providerPaymentId: paymentTx.provider_payment_id,
      refund: claimed[0],
    };
  });

  if (claim.action === 'RETURN') {
    return claim.result;
  }

  // Phase B: Call Razorpay OUTSIDE any PostgreSQL transaction.
  let createdRefund: RazorpayRefund;
  try {
    createdRefund = await providerClient.createRefund({
      paymentId: claim.providerPaymentId,
      amountMinor: claim.refund.amount_minor,
      receipt: claim.refund.id,
      idempotencyKey: claim.refund.id,
      notes: {
        stagecraftRefundId: claim.refund.id,
        reason: claim.refund.reason,
      },
    });
  } catch (error) {
    if (error instanceof RazorpayProviderError && !error.isUncertain) {
      const safeMessage =
        error.providerDescription ??
        (error.providerCode ? `Provider rejected refund (${error.providerCode}).` : 'Provider rejected refund.');

      const failedRow = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${hierarchy.bookingId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${hierarchy.paymentAttemptId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM payment_transactions WHERE id = ${hierarchy.paymentTransactionId}::uuid FOR UPDATE`;

        const updated = await tx.$queryRaw<LockedRefundRow[]>`
          UPDATE refunds
          SET status = 'FAILED'::"RefundStatus",
              failure_message = ${safeMessage},
              updated_at = clock_timestamp()
          WHERE id = ${claim.refund.id}::uuid
          RETURNING
            id,
            payment_transaction_id,
            provider_refund_id,
            idempotency_key,
            amount_minor,
            currency_code,
            reason,
            status,
            failure_message,
            processed_at,
            updated_at
        `;
        return updated[0];
      });

      return {
        status: 422,
        body: {
          error: 'REFUND_REJECTED',
          message: safeMessage,
          refund: buildRefundDto(failedRow),
        },
      };
    }

    let safeMessage = 'Refund outcome was uncertain; reconcile before retrying.';
    if (error instanceof RazorpayNetworkError) {
      safeMessage = `${error.kind}: ${error.message}`;
    } else if (error instanceof RazorpayMalformedResponseError) {
      safeMessage = `MALFORMED_RESPONSE: ${error.message}`;
    } else if (error instanceof RazorpayProviderError) {
      safeMessage = `HTTP_${error.statusCode}: ${error.providerDescription ?? error.message}`;
    }

    const { row: uncertainRow } = await markRefundUncertain(claim.refund.id, safeMessage, {
      status: claim.refund.status,
      updatedAt: claim.refund.updated_at,
    });
    return {
      status: 503,
      body: {
        error: 'REFUND_OUTCOME_UNCERTAIN',
        message: 'Refund outcome is uncertain. Reconcile before retrying.',
        refund: uncertainRow ? buildRefundDto(uncertainRow) : undefined,
      },
    };
  }

  // Strictly validate returned refund against local record.
  if (
    !createdRefund.id ||
    createdRefund.payment_id !== claim.providerPaymentId ||
    createdRefund.amount !== claim.refund.amount_minor ||
    createdRefund.currency !== claim.refund.currency_code
  ) {
    const { row: uncertainRow } = await markRefundUncertain(
      claim.refund.id,
      'PROVIDER_REFUND_MISMATCH: Provider refund response disagreed with local payment ID, amount, or currency.',
      { status: claim.refund.status, updatedAt: claim.refund.updated_at },
    );
    return {
      status: 502,
      body: {
        error: 'REFUND_OUTCOME_UNCERTAIN',
        message: 'Provider returned an inconsistent refund response; manual reconciliation required.',
        refund: uncertainRow ? buildRefundDto(uncertainRow) : undefined,
      },
    };
  }

  const { row: saved } = await persistMatchedProviderRefund({
    hierarchy,
    providerRefund: createdRefund,
    expectedStatus: claim.refund.status,
    expectedUpdatedAt: claim.refund.updated_at,
  });

  return {
    status: 200,
    body: {
      outcome: saved.status === 'PROCESSED' ? 'PROCESSED' : saved.status === 'FAILED' ? 'FAILED' : 'PROCESSING',
      refund: buildRefundDto(saved),
    },
  };
}

/**
 * Reconciles a PROCESSING or UNCERTAIN refund by fetching all refunds for the
 * exact providerPaymentId and matching unambiguously by providerRefundId,
 * receipt, or notes.stagecraftRefundId.
 *
 * Never treats an empty provider result as proof that a refund request failed.
 */
export async function reconcileRefund(params: {
  refundId: string;
  client?: RazorpayClient;
}): Promise<RefundOperationResult> {
  const providerClient = resolveClient(params.client);
  const hierarchy = await loadRefundHierarchy(params.refundId);

  if (!hierarchy) {
    return {
      status: 404,
      body: { error: 'REFUND_NOT_FOUND', message: 'Refund record not found.' },
    };
  }

  const snapshot = await prisma.refund.findUnique({
    where: { id: hierarchy.refundId },
    select: {
      id: true,
      providerRefundId: true,
      amountMinor: true,
      currencyCode: true,
      status: true,
      updatedAt: true,
      paymentTransaction: {
        select: {
          providerPaymentId: true,
        },
      },
    },
  });

  if (!snapshot) {
    return {
      status: 404,
      body: { error: 'REFUND_NOT_FOUND', message: 'Refund record not found.' },
    };
  }

  // Terminal local refunds must never be overwritten by reconciliation.
  if (snapshot.status === 'PROCESSED' || snapshot.status === 'FAILED') {
    return {
      status: 200,
      body: {
        outcome: snapshot.status,
        alreadyTerminal: true,
        refund: {
          id: snapshot.id,
          providerRefundId: snapshot.providerRefundId,
          amountMinor: snapshot.amountMinor,
          currencyCode: snapshot.currencyCode,
          status: snapshot.status,
        },
      },
    };
  }

  const expectedSnapshot = {
    status: snapshot.status,
    updatedAt: snapshot.updatedAt,
  };
  const expectedPaymentId = snapshot.paymentTransaction.providerPaymentId;

  let remoteRefunds: RazorpayRefund[];
  try {
    remoteRefunds = await providerClient.fetchRefundsForPayment(expectedPaymentId);
  } catch {
    const { row: uncertainRow, updated } = await markRefundUncertain(
      snapshot.id,
      'RECONCILIATION_FETCH_FAILED: Unable to fetch refunds from provider.',
      expectedSnapshot,
    );
    if (!updated) {
      return {
        status: 409,
        body: {
          error: 'REFUND_STATE_CHANGED',
          message: 'Refund state changed concurrently; skipped stale reconciliation update.',
          refund: uncertainRow ? buildRefundDto(uncertainRow) : undefined,
        },
      };
    }
    return {
      status: 503,
      body: {
        error: 'REFUND_RECONCILIATION_FAILED',
        message: 'Unable to fetch refund records from provider right now.',
        refund: uncertainRow ? buildRefundDto(uncertainRow) : undefined,
      },
    };
  }

  const matches = remoteRefunds.filter((remote) =>
    refundMatchesLocal(remote, snapshot, expectedPaymentId),
  );

  if (matches.length === 1) {
    const { row: saved, updated } = await persistMatchedProviderRefund({
      hierarchy,
      providerRefund: matches[0],
      expectedStatus: snapshot.status,
      expectedUpdatedAt: snapshot.updatedAt,
    });
    if (!updated) {
      if (saved.status === 'PROCESSED' || saved.status === 'FAILED') {
        return {
          status: 200,
          body: {
            outcome: saved.status,
            alreadyTerminal: true,
            staleSkipped: true,
            refund: buildRefundDto(saved),
          },
        };
      }
      return {
        status: 409,
        body: {
          error: 'REFUND_STATE_CHANGED',
          message: 'Refund state changed concurrently; skipped stale reconciliation update.',
          refund: buildRefundDto(saved),
        },
      };
    }
    return {
      status: 200,
      body: {
        outcome:
          saved.status === 'PROCESSED'
            ? 'PROCESSED'
            : saved.status === 'FAILED'
              ? 'FAILED'
              : 'PROCESSING',
        refund: buildRefundDto(saved),
      },
    };
  }

  if (matches.length > 1) {
    const { row: uncertainRow, updated } = await markRefundUncertain(
      snapshot.id,
      'MULTIPLE_MATCHING_REFUNDS: More than one provider refund matched this local refund.',
      expectedSnapshot,
    );
    if (!updated) {
      return {
        status: 409,
        body: {
          error: 'REFUND_STATE_CHANGED',
          message: 'Refund state changed concurrently; skipped stale reconciliation update.',
          refund: uncertainRow ? buildRefundDto(uncertainRow) : undefined,
        },
      };
    }
    return {
      status: 409,
      body: {
        error: 'REFUND_RECONCILIATION_AMBIGUOUS',
        message: 'Multiple provider refunds matched this record; manual review required.',
        refund: uncertainRow ? buildRefundDto(uncertainRow) : undefined,
      },
    };
  }

  // Zero matches does NOT prove the previous refund request failed.
  const { row: uncertainRow, updated } = await markRefundUncertain(
    snapshot.id,
    'NO_MATCHING_REFUND_YET: Provider did not return a matching refund; outcome remains uncertain.',
    expectedSnapshot,
  );
  if (!updated) {
    return {
      status: 409,
      body: {
        error: 'REFUND_STATE_CHANGED',
        message: 'Refund state changed concurrently; skipped stale reconciliation update.',
        refund: uncertainRow ? buildRefundDto(uncertainRow) : undefined,
      },
    };
  }
  return {
    status: 503,
    body: {
      error: 'REFUND_OUTCOME_UNCERTAIN',
      message: 'No matching provider refund found yet; outcome remains uncertain.',
      refund: uncertainRow ? buildRefundDto(uncertainRow) : undefined,
    },
  };
}
