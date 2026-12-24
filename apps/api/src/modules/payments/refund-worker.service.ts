import { prisma } from '../../config/prisma.js';
import type { PaymentTransactionStatus, RefundStatus } from '../../generated/prisma/client.js';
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
import { executeRefund, reconcileRefund } from './refunds.service.js';

export interface RefundWorkerOptions {
  client?: RazorpayClient;
  batchSize?: number;
  staleProcessingMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxRetryAttempts?: number;
}

export interface RefundBatchSummary {
  scanned: number;
  processed: number;
  stillProcessing: number;
  uncertain: number;
  failed: number;
  skipped: number;
}

interface CandidateRefundRow {
  id: string;
  status: RefundStatus;
  provider_refund_id: string | null;
  failure_message: string | null;
  attempt_count: number;
  updated_at: Date;
  next_retry_at: Date | null;
}

interface LockedHierarchyRefund {
  refundId: string;
  paymentTransactionId: string;
  paymentAttemptId: string;
  bookingId: string;
}

const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_STALE_PROCESSING_MS = 60_000;
const DEFAULT_BASE_BACKOFF_MS = 30_000;
const DEFAULT_MAX_BACKOFF_MS = 30 * 60_000;
const DEFAULT_MAX_RETRY_ATTEMPTS = 8;

export function computeExponentialBackoffMs(
  attemptCount: number,
  baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
  maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
): number {
  const exponent = Math.max(0, attemptCount - 1);
  return Math.min(baseBackoffMs * 2 ** exponent, maxBackoffMs);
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

async function loadHierarchy(refundId: string): Promise<LockedHierarchyRefund | null> {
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

async function scheduleRefundBackoff(params: {
  refundId: string;
  status: 'UNCERTAIN' | 'PROCESSING';
  failureMessage: string | null;
  baseBackoffMs: number;
  maxBackoffMs: number;
}): Promise<void> {
  const hierarchy = await loadHierarchy(params.refundId);
  if (!hierarchy) return;

  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${hierarchy.bookingId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${hierarchy.paymentAttemptId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payment_transactions WHERE id = ${hierarchy.paymentTransactionId}::uuid FOR UPDATE`;

    const rows = await tx.$queryRaw<Array<{ id: string; attempt_count: number; status: RefundStatus }>>`
      SELECT id, attempt_count, status
      FROM refunds
      WHERE id = ${hierarchy.refundId}::uuid
      FOR UPDATE
    `;
    const current = rows[0];
    if (!current || current.status === 'PROCESSED' || current.status === 'FAILED') {
      return;
    }

    const nextAttempt = current.attempt_count + 1;
    const delayMs = computeExponentialBackoffMs(
      nextAttempt,
      params.baseBackoffMs,
      params.maxBackoffMs,
    );

    await tx.$executeRaw`
      UPDATE refunds
      SET
        status = ${params.status}::"RefundStatus",
        attempt_count = ${nextAttempt},
        next_retry_at = clock_timestamp() + make_interval(secs => ${delayMs / 1000}),
        failure_message = COALESCE(${params.failureMessage}, failure_message),
        updated_at = clock_timestamp()
      WHERE id = ${hierarchy.refundId}::uuid
    `;
  });
}

async function clearRetrySchedule(refundId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE refunds
    SET next_retry_at = NULL,
        updated_at = clock_timestamp()
    WHERE id = ${refundId}::uuid
      AND status IN ('PROCESSED'::"RefundStatus", 'FAILED'::"RefundStatus")
  `;
}

/**
 * Retries an UNCERTAIN refund ONLY after reconciliation returned zero matches
 * and backoff has elapsed, using the exact same idempotencyKey (`refund.id`),
 * receipt (`refund.id`), and amountMinor. Never generates a new key.
 *
 * Canonical lock order:
 *   1. bookings -> 2. payment_attempts -> 3. payment_transactions -> 4. refunds
 */
async function retryUncertainRefundWithSameKey(params: {
  refundId: string;
  client: RazorpayClient;
  baseBackoffMs: number;
  maxBackoffMs: number;
  maxRetryAttempts: number;
}): Promise<'processed' | 'stillProcessing' | 'uncertain' | 'failed' | 'skipped'> {
  const hierarchy = await loadHierarchy(params.refundId);
  if (!hierarchy) return 'skipped';

  type ClaimResult =
    | { action: 'SKIP' }
    | {
        action: 'RETRY_REMOTE';
        providerPaymentId: string;
        amountMinor: number;
        currencyCode: string;
        reason: string;
        id: string;
        attemptCount: number;
      };

  const claim = await prisma.$transaction<ClaimResult>(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${hierarchy.bookingId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${hierarchy.paymentAttemptId}::uuid FOR UPDATE`;

    const txRows = await tx.$queryRaw<
      Array<{ id: string; provider_payment_id: string; amount_minor: number; status: PaymentTransactionStatus }>
    >`
      SELECT id, provider_payment_id, amount_minor, status
      FROM payment_transactions
      WHERE id = ${hierarchy.paymentTransactionId}::uuid
      FOR UPDATE
    `;
    const paymentTx = txRows[0];

    const refundRows = await tx.$queryRaw<
      Array<{
        id: string;
        provider_refund_id: string | null;
        amount_minor: number;
        currency_code: string;
        reason: string;
        status: RefundStatus;
        failure_message: string | null;
        attempt_count: number;
        next_retry_at: Date | null;
        db_now: Date;
      }>
    >`
      SELECT
        id,
        provider_refund_id,
        amount_minor,
        currency_code,
        reason,
        status,
        failure_message,
        attempt_count,
        next_retry_at,
        clock_timestamp() AS db_now
      FROM refunds
      WHERE id = ${hierarchy.refundId}::uuid
      FOR UPDATE
    `;
    const refund = refundRows[0];

    if (
      !refund ||
      !paymentTx ||
      paymentTx.status !== 'CAPTURED' ||
      refund.status !== 'UNCERTAIN' ||
      refund.provider_refund_id !== null ||
      refund.attempt_count >= params.maxRetryAttempts ||
      (refund.failure_message?.startsWith('MULTIPLE_MATCHING_REFUNDS') ?? false) ||
      (refund.next_retry_at !== null && refund.next_retry_at.getTime() > refund.db_now.getTime())
    ) {
      return { action: 'SKIP' };
    }

    const sumRows = await tx.$queryRaw<Array<{ total_reserved: bigint | number | string }>>`
      SELECT COALESCE(SUM(amount_minor), 0) AS total_reserved
      FROM refunds
      WHERE payment_transaction_id = ${paymentTx.id}::uuid
        AND status <> 'FAILED'::"RefundStatus"
    `;
    if (Number(sumRows[0]?.total_reserved ?? 0) > paymentTx.amount_minor) {
      return { action: 'SKIP' };
    }

    const nextAttempt = refund.attempt_count + 1;
    await tx.$executeRaw`
      UPDATE refunds
      SET
        status = 'PROCESSING'::"RefundStatus",
        attempt_count = ${nextAttempt},
        next_retry_at = NULL,
        updated_at = clock_timestamp()
      WHERE id = ${refund.id}::uuid
        AND status = 'UNCERTAIN'::"RefundStatus"
    `;

    return {
      action: 'RETRY_REMOTE',
      id: refund.id,
      providerPaymentId: paymentTx.provider_payment_id,
      amountMinor: refund.amount_minor,
      currencyCode: refund.currency_code,
      reason: refund.reason,
      attemptCount: nextAttempt,
    };
  });

  if (claim.action === 'SKIP') {
    return 'skipped';
  }

  let remoteRefund: RazorpayRefund;
  try {
    remoteRefund = await params.client.createRefund({
      paymentId: claim.providerPaymentId,
      amountMinor: claim.amountMinor,
      receipt: claim.id,
      idempotencyKey: claim.id, // Exact same key as original attempt.
      notes: {
        stagecraftRefundId: claim.id,
        reason: claim.reason,
      },
    });
  } catch (error) {
    if (error instanceof RazorpayProviderError && !error.isUncertain) {
      const safeMessage =
        error.providerDescription ??
        (error.providerCode ? `Provider rejected refund (${error.providerCode}).` : 'Provider rejected refund.');

      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${hierarchy.bookingId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${hierarchy.paymentAttemptId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM payment_transactions WHERE id = ${hierarchy.paymentTransactionId}::uuid FOR UPDATE`;
        await tx.$executeRaw`
          UPDATE refunds
          SET status = 'FAILED'::"RefundStatus",
              failure_message = ${safeMessage},
              next_retry_at = NULL,
              updated_at = clock_timestamp()
          WHERE id = ${claim.id}::uuid
        `;
      });
      return 'failed';
    }

    let safeMessage = 'Refund retry outcome was uncertain.';
    if (error instanceof RazorpayNetworkError) {
      safeMessage = `${error.kind}: ${error.message}`;
    } else if (error instanceof RazorpayMalformedResponseError) {
      safeMessage = `MALFORMED_RESPONSE: ${error.message}`;
    } else if (error instanceof RazorpayProviderError) {
      safeMessage = `HTTP_${error.statusCode}: ${error.providerDescription ?? error.message}`;
    }

    await scheduleRefundBackoff({
      refundId: claim.id,
      status: 'UNCERTAIN',
      failureMessage: safeMessage,
      baseBackoffMs: params.baseBackoffMs,
      maxBackoffMs: params.maxBackoffMs,
    });
    return 'uncertain';
  }

  if (
    !remoteRefund.id ||
    remoteRefund.payment_id !== claim.providerPaymentId ||
    remoteRefund.amount !== claim.amountMinor ||
    remoteRefund.currency !== claim.currencyCode
  ) {
    await scheduleRefundBackoff({
      refundId: claim.id,
      status: 'UNCERTAIN',
      failureMessage:
        'PROVIDER_REFUND_MISMATCH: Provider refund response disagreed with local record.',
      baseBackoffMs: params.baseBackoffMs,
      maxBackoffMs: params.maxBackoffMs,
    });
    return 'uncertain';
  }

  const nextStatus: RefundStatus =
    remoteRefund.status === 'processed'
      ? 'PROCESSED'
      : remoteRefund.status === 'failed'
        ? 'FAILED'
        : 'PROCESSING';

  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${hierarchy.bookingId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${hierarchy.paymentAttemptId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payment_transactions WHERE id = ${hierarchy.paymentTransactionId}::uuid FOR UPDATE`;
    await tx.$executeRaw`
      UPDATE refunds
      SET
        provider_refund_id = ${remoteRefund.id},
        status = ${nextStatus}::"RefundStatus",
        next_retry_at = NULL,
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
      WHERE id = ${claim.id}::uuid
    `;
  });

  if (nextStatus === 'PROCESSED') return 'processed';
  if (nextStatus === 'FAILED') return 'failed';
  return 'stillProcessing';
}

/**
 * Discovers bounded candidate refunds without holding locks, then processes each
 * candidate using canonical lock order (Booking -> PaymentAttempt -> PaymentTransaction -> Refund).
 */
export async function runRefundRecoveryBatch(
  options: RefundWorkerOptions = {},
): Promise<RefundBatchSummary> {
  const client = resolveClient(options.client);
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const staleProcessingMs = options.staleProcessingMs ?? DEFAULT_STALE_PROCESSING_MS;
  const baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const maxRetryAttempts = options.maxRetryAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS;

  const candidates = await prisma.$queryRaw<CandidateRefundRow[]>`
    SELECT
      id,
      status,
      provider_refund_id,
      failure_message,
      attempt_count,
      updated_at,
      next_retry_at
    FROM refunds
    WHERE
      (status = 'PENDING'::"RefundStatus" AND (next_retry_at IS NULL OR next_retry_at <= clock_timestamp()))
      OR (status = 'PROCESSING'::"RefundStatus" AND updated_at <= clock_timestamp() - make_interval(secs => ${staleProcessingMs / 1000}))
      OR (status = 'UNCERTAIN'::"RefundStatus" AND (next_retry_at IS NULL OR next_retry_at <= clock_timestamp()))
    ORDER BY updated_at ASC, id ASC
    LIMIT ${batchSize}
  `;

  const summary: RefundBatchSummary = {
    scanned: candidates.length,
    processed: 0,
    stillProcessing: 0,
    uncertain: 0,
    failed: 0,
    skipped: 0,
  };

  for (const candidate of candidates) {
    if (candidate.status === 'PENDING') {
      const result = await executeRefund({ refundId: candidate.id, client });
      const outcome = result.body.outcome;
      if (outcome === 'PROCESSED' || outcome === 'ALREADY_PROCESSED') {
        await clearRetrySchedule(candidate.id);
        summary.processed += 1;
      } else if (outcome === 'PROCESSING') {
        summary.stillProcessing += 1;
      } else if (result.body.error === 'REFUND_REJECTED') {
        await clearRetrySchedule(candidate.id);
        summary.failed += 1;
      } else if (result.body.error === 'REFUND_OUTCOME_UNCERTAIN') {
        await scheduleRefundBackoff({
          refundId: candidate.id,
          status: 'UNCERTAIN',
          failureMessage: null,
          baseBackoffMs,
          maxBackoffMs,
        });
        summary.uncertain += 1;
      } else {
        summary.skipped += 1;
      }
      continue;
    }

    if (candidate.status === 'PROCESSING') {
      const recRes = await reconcileRefund({ refundId: candidate.id, client });
      if (recRes.body.error === 'REFUND_STATE_CHANGED') {
        summary.skipped += 1;
        continue;
      }
      const outcome = recRes.body.outcome;
      if (outcome === 'PROCESSED') {
        await clearRetrySchedule(candidate.id);
        summary.processed += 1;
      } else if (outcome === 'FAILED') {
        await clearRetrySchedule(candidate.id);
        summary.failed += 1;
      } else if (outcome === 'PROCESSING') {
        await scheduleRefundBackoff({
          refundId: candidate.id,
          status: 'PROCESSING',
          failureMessage: null,
          baseBackoffMs,
          maxBackoffMs,
        });
        summary.stillProcessing += 1;
      } else {
        await scheduleRefundBackoff({
          refundId: candidate.id,
          status: 'UNCERTAIN',
          failureMessage: null,
          baseBackoffMs,
          maxBackoffMs,
        });
        summary.uncertain += 1;
      }
      continue;
    }

    // UNCERTAIN: always reconcile first before considering a same-key retry.
    const recRes = await reconcileRefund({ refundId: candidate.id, client });
    if (recRes.body.error === 'REFUND_STATE_CHANGED') {
      summary.skipped += 1;
      continue;
    }
    const recOutcome = recRes.body.outcome;
    if (recOutcome === 'PROCESSED') {
      await clearRetrySchedule(candidate.id);
      summary.processed += 1;
      continue;
    }
    if (recOutcome === 'FAILED') {
      await clearRetrySchedule(candidate.id);
      summary.failed += 1;
      continue;
    }
    if (recOutcome === 'PROCESSING') {
      summary.stillProcessing += 1;
      continue;
    }

    if (recRes.body.error === 'REFUND_RECONCILIATION_AMBIGUOUS') {
      await scheduleRefundBackoff({
        refundId: candidate.id,
        status: 'UNCERTAIN',
        failureMessage: null,
        baseBackoffMs,
        maxBackoffMs,
      });
      summary.uncertain += 1;
      continue;
    }

    // No match found yet: retry using the EXACT SAME idempotencyKey if eligible.
    const retryResult = await retryUncertainRefundWithSameKey({
      refundId: candidate.id,
      client,
      baseBackoffMs,
      maxBackoffMs,
      maxRetryAttempts,
    });

    if (retryResult === 'processed') {
      summary.processed += 1;
    } else if (retryResult === 'failed') {
      summary.failed += 1;
    } else if (retryResult === 'stillProcessing') {
      summary.stillProcessing += 1;
    } else if (retryResult === 'uncertain') {
      summary.uncertain += 1;
    } else {
      summary.skipped += 1;
    }
  }

  return summary;
}

export interface RefundWorkerHandle {
  stop: () => Promise<void>;
  isRunning: () => boolean;
}

/**
 * Starts a polling refund recovery loop with in-process overlap protection
 * and graceful shutdown support.
 */
export function startRefundRecoveryWorker(
  options: RefundWorkerOptions & {
    pollIntervalMs?: number;
    onBatch?: (summary: RefundBatchSummary) => void;
    onError?: (error: unknown) => void;
  } = {},
): RefundWorkerHandle {
  const pollIntervalMs = options.pollIntervalMs ?? 30_000;
  let stopped = false;
  let activeRun: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;

  const tick = () => {
    if (stopped || activeRun) return;

    activeRun = (async () => {
      try {
        const summary = await runRefundRecoveryBatch(options);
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
