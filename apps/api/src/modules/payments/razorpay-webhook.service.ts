import crypto from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import type {
  Prisma,
  RefundStatus,
  WebhookProcessingStatus,
} from '../../generated/prisma/client.js';
import { AppError } from '../../shared/errors.js';
import {
  emitSeatsUpdatedSafely,
  type SeatEventPublisher,
} from '../realtime/seat-events.publisher.js';
import {
  processVerifiedProviderPayment,
  type PaymentProcessingResult,
} from './payment-processing.service.js';
import {
  createRazorpayClient,
  type RazorpayClient,
  type RazorpayPayment,
} from './razorpay.client.js';
import {
  getRazorpayApiConfig,
  getRazorpayWebhookSecret,
  RazorpayConfigError,
} from './razorpay.config.js';
import { verifyRazorpayWebhookSignature } from './razorpay.signature.js';

const SUPPORTED_PAYMENT_EVENTS = new Set([
  'payment.authorized',
  'payment.captured',
  'payment.failed',
]);

const SUPPORTED_REFUND_EVENTS = new Set([
  'refund.created',
  'refund.processed',
  'refund.failed',
]);

const RECONCILIATION_ERROR_CODES = new Set([
  'UNSUPPORTED_PAYMENT_STATUS',
  'PAYMENT_STATUS_INCONSISTENT',
  'PAYMENT_AMOUNT_MISMATCH',
  'PAYMENT_CURRENCY_MISMATCH',
  'PROVIDER_ORDER_MISMATCH',
  'PAYMENT_ORDER_MISMATCH',
  'PAYMENT_ID_OWNERSHIP_CONFLICT',
]);

const eventIdHeaderSchema = z
  .string({ required_error: 'x-razorpay-event-id header is required.' })
  .trim()
  .min(1, 'x-razorpay-event-id header cannot be empty.')
  .max(128, 'x-razorpay-event-id header is too long.');

const webhookEnvelopeSchema = z.object({
  event: z.string().trim().min(1),
  payload: z.unknown().optional(),
});

const paymentEventPayloadSchema = z.object({
  payment: z.object({
    entity: z.object({
      id: z.string().trim().min(1),
      order_id: z.string().trim().min(1),
      amount: z.number().int().nonnegative().optional(),
      currency: z.string().trim().min(3).max(3).optional(),
    }),
  }),
});

const refundEventPayloadSchema = z.object({
  refund: z.object({
    entity: z.object({
      id: z.string().trim().min(1),
      payment_id: z.string().trim().min(1),
      amount: z.number().int().positive(),
      currency: z.string().trim().min(3).max(3),
      status: z.enum(['pending', 'processed', 'failed']),
      receipt: z.string().nullable().optional(),
      notes: z.record(z.string(), z.unknown()).nullable().optional(),
    }),
  }),
});

const uuidSchema = z.string().uuid();

function mapRefundStatus(status: 'pending' | 'processed' | 'failed'): RefundStatus {
  if (status === 'processed') return 'PROCESSED';
  if (status === 'failed') return 'FAILED';
  return 'PROCESSING';
}

function collectLocalRefundIdCandidates(entity: {
  receipt?: string | null;
  notes?: Record<string, unknown> | null;
}): string[] {
  const ids = new Set<string>();
  if (entity.receipt) {
    const parsedReceipt = uuidSchema.safeParse(entity.receipt.trim());
    if (parsedReceipt.success) {
      ids.add(parsedReceipt.data);
    }
  }
  const noteId = entity.notes?.stagecraftRefundId;
  if (typeof noteId === 'string') {
    const parsedNote = uuidSchema.safeParse(noteId.trim());
    if (parsedNote.success) {
      ids.add(parsedNote.data);
    }
  }
  return [...ids];
}

interface MatchedLocalRefund {
  id: string;
  providerRefundId: string | null;
  amountMinor: number;
  currencyCode: string;
  paymentTransactionId: string;
  providerPaymentId: string;
  paymentAttemptId: string;
  bookingId: string;
}

async function handleRefundWebhookEvent(params: {
  providerEventId: string;
  eventType: string;
  payloadHash: string;
  payload: unknown;
}): Promise<WebhookHandlingResult> {
  const parsed = refundEventPayloadSchema.safeParse(params.payload);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        error: 'INVALID_WEBHOOK_PAYLOAD',
        message: 'Refund webhook payload is missing required refund entity fields.',
      },
    };
  }

  const entity = parsed.data.refund.entity;
  const candidateIds = collectLocalRefundIdCandidates(entity);

  const orConditions: Prisma.RefundWhereInput[] = [{ providerRefundId: entity.id }];
  if (candidateIds.length > 0) {
    orConditions.push({ id: { in: candidateIds } });
  }

  const matches = await prisma.refund.findMany({
    where: { OR: orConditions },
    select: {
      id: true,
      providerRefundId: true,
      amountMinor: true,
      currencyCode: true,
      paymentTransactionId: true,
      paymentTransaction: {
        select: {
          providerPaymentId: true,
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

  if (matches.length === 0) {
    const inserted = await recordTerminalWebhookEvent({
      providerEventId: params.providerEventId,
      eventType: params.eventType,
      payloadHash: params.payloadHash,
      status: 'REQUIRES_RECONCILIATION',
      processingError:
        'UNMATCHED_LOCAL_REFUND: Signed refund event did not match any local refund record.',
    });
    return {
      status: 200,
      body: {
        outcome: inserted ? 'REQUIRES_RECONCILIATION' : 'DUPLICATE_EVENT',
        reason: 'UNMATCHED_LOCAL_REFUND',
      },
    };
  }

  if (matches.length > 1) {
    const inserted = await recordTerminalWebhookEvent({
      providerEventId: params.providerEventId,
      eventType: params.eventType,
      payloadHash: params.payloadHash,
      status: 'REQUIRES_RECONCILIATION',
      processingError:
        'AMBIGUOUS_LOCAL_REFUND: Signed refund event matched multiple local refund records.',
    });
    return {
      status: 200,
      body: {
        outcome: inserted ? 'REQUIRES_RECONCILIATION' : 'DUPLICATE_EVENT',
        reason: 'AMBIGUOUS_LOCAL_REFUND',
      },
    };
  }

  const rawMatch = matches[0];
  const local: MatchedLocalRefund = {
    id: rawMatch.id,
    providerRefundId: rawMatch.providerRefundId,
    amountMinor: rawMatch.amountMinor,
    currencyCode: rawMatch.currencyCode,
    paymentTransactionId: rawMatch.paymentTransactionId,
    providerPaymentId: rawMatch.paymentTransaction.providerPaymentId,
    paymentAttemptId: rawMatch.paymentTransaction.paymentAttemptId,
    bookingId: rawMatch.paymentTransaction.paymentAttempt.bookingId,
  };

  let mismatchReason: string | null = null;
  if (local.providerPaymentId !== entity.payment_id) {
    mismatchReason = 'REFUND_PAYMENT_ID_MISMATCH: Refund payment_id disagrees with local transaction.';
  } else if (local.amountMinor !== entity.amount) {
    mismatchReason = 'REFUND_AMOUNT_MISMATCH: Refund amount disagrees with local record.';
  } else if (local.currencyCode !== entity.currency) {
    mismatchReason = 'REFUND_CURRENCY_MISMATCH: Refund currency disagrees with local record.';
  } else if (local.providerRefundId && local.providerRefundId !== entity.id) {
    mismatchReason = 'REFUND_ID_CONFLICT: Local refund already references a different provider refund ID.';
  }

  if (mismatchReason) {
    const inserted = await recordTerminalWebhookEvent({
      providerEventId: params.providerEventId,
      eventType: params.eventType,
      payloadHash: params.payloadHash,
      status: 'REQUIRES_RECONCILIATION',
      processingError: mismatchReason,
    });
    return {
      status: 200,
      body: {
        outcome: inserted ? 'REQUIRES_RECONCILIATION' : 'DUPLICATE_EVENT',
        reason: mismatchReason.split(':')[0],
      },
    };
  }

  const targetStatus = mapRefundStatus(entity.status);

  // Single atomic transaction with canonical lock order:
  //   1. payment_webhook_events claim
  //   2. bookings (FOR UPDATE)
  //   3. payment_attempts (FOR UPDATE)
  //   4. payment_transactions (FOR UPDATE) — never mutated
  //   5. refunds (FOR UPDATE)
  return prisma.$transaction(async (tx) => {
    const claimedEventId = await claimWebhookEvent(tx, {
      providerEventId: params.providerEventId,
      eventType: params.eventType,
      payloadHash: params.payloadHash,
      status: 'PROCESSED',
    });

    if (!claimedEventId) {
      return {
        status: 200,
        body: {
          outcome: 'DUPLICATE_EVENT',
          eventType: params.eventType,
        },
      };
    }

    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${local.bookingId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${local.paymentAttemptId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payment_transactions WHERE id = ${local.paymentTransactionId}::uuid FOR UPDATE`;

    const refundRows = await tx.$queryRaw<
      Array<{
        id: string;
        provider_refund_id: string | null;
        amount_minor: number;
        currency_code: string;
        status: RefundStatus;
      }>
    >`
      SELECT id, provider_refund_id, amount_minor, currency_code, status
      FROM refunds
      WHERE id = ${local.id}::uuid
      FOR UPDATE
    `;
    const current = refundRows[0];

    // Revalidate under lock against concurrent updates.
    if (
      !current ||
      (current.provider_refund_id && current.provider_refund_id !== entity.id) ||
      current.amount_minor !== entity.amount ||
      current.currency_code !== entity.currency
    ) {
      await tx.paymentWebhookEvent.update({
        where: { id: claimedEventId },
        data: {
          status: 'REQUIRES_RECONCILIATION',
          processingError:
            'REFUND_STATE_CONFLICT: Local refund changed concurrently and conflicted with webhook.',
        },
      });
      return {
        status: 200,
        body: {
          outcome: 'REQUIRES_RECONCILIATION',
          reason: 'REFUND_STATE_CONFLICT',
        },
      };
    }

    // Protect terminal states (PROCESSED and FAILED).
    if (current.status === 'PROCESSED' || current.status === 'FAILED') {
      if (targetStatus === 'PROCESSING' || targetStatus === current.status) {
        // Stale pending/created event or duplicate terminal state: never regress.
        return {
          status: 200,
          body: {
            outcome: 'PROCESSED',
            eventType: params.eventType,
            refundOutcome:
              targetStatus === current.status ? 'ALREADY_IN_STATE' : 'STALE_EVENT_IGNORED',
          },
        };
      }

      // Opposite terminal state (e.g., PROCESSED vs FAILED) -> record for reconciliation.
      await tx.paymentWebhookEvent.update({
        where: { id: claimedEventId },
        data: {
          status: 'REQUIRES_RECONCILIATION',
          processingError: `CONFLICTING_TERMINAL_REFUND_STATUS: Local refund is ${current.status} but webhook reported ${targetStatus}.`,
        },
      });
      return {
        status: 200,
        body: {
          outcome: 'REQUIRES_RECONCILIATION',
          reason: 'CONFLICTING_TERMINAL_REFUND_STATUS',
        },
      };
    }

    // Advance non-terminal refund (PENDING, PROCESSING, UNCERTAIN) -> targetStatus.
    await tx.$executeRaw`
      UPDATE refunds
      SET
        provider_refund_id = ${entity.id},
        status = ${targetStatus}::"RefundStatus",
        failure_message = CASE
          WHEN ${targetStatus}::"RefundStatus" = 'FAILED'::"RefundStatus"
          THEN 'Provider reported refund failure.'
          ELSE NULL
        END,
        processed_at = CASE
          WHEN ${targetStatus}::"RefundStatus" = 'PROCESSED'::"RefundStatus"
          THEN COALESCE(processed_at, clock_timestamp())
          ELSE processed_at
        END,
        next_retry_at = CASE
          WHEN ${targetStatus}::"RefundStatus" IN ('PROCESSED'::"RefundStatus", 'FAILED'::"RefundStatus")
          THEN NULL
          ELSE next_retry_at
        END,
        updated_at = clock_timestamp()
      WHERE id = ${current.id}::uuid
    `;

    return {
      status: 200,
      body: {
        outcome: 'PROCESSED',
        eventType: params.eventType,
        refundOutcome: targetStatus,
      },
    };
  });
}

export type PaymentProcessorFn = (params: {
  tx?: Prisma.TransactionClient;
  bookingId: string;
  paymentAttemptId: string;
  expectedOrderId: string;
  providerPayment: RazorpayPayment;
}) => Promise<PaymentProcessingResult>;

export interface WebhookHandlingResult {
  status: number;
  body: Record<string, unknown>;
}

function sha256Hex(rawBody: Buffer): string {
  return crypto.createHash('sha256').update(rawBody).digest('hex');
}

function resolveWebhookDependencies(params: {
  client?: RazorpayClient;
  webhookSecret?: string;
}): { client?: RazorpayClient; webhookSecret: string } {
  try {
    const webhookSecret = params.webhookSecret ?? getRazorpayWebhookSecret();
    return { client: params.client, webhookSecret };
  } catch (error) {
    if (error instanceof RazorpayConfigError) {
      throw new AppError(500, error.code, error.message);
    }
    throw error;
  }
}

function resolveProviderClient(client?: RazorpayClient): RazorpayClient {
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

/**
 * Atomically claims a webhook event row inside the caller's transaction.
 * Returns the claimed row ID, or null if this event ID already exists in a committed row.
 */
async function claimWebhookEvent(
  tx: Prisma.TransactionClient,
  params: {
    providerEventId: string;
    eventType: string;
    payloadHash: string;
    status: WebhookProcessingStatus;
    processingError?: string | null;
  },
): Promise<string | null> {
  const newId = crypto.randomUUID();
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO payment_webhook_events (
      id,
      provider_event_id,
      event_type,
      payload_hash,
      status,
      processing_error,
      processed_at
    )
    VALUES (
      ${newId}::uuid,
      ${params.providerEventId},
      ${params.eventType},
      ${params.payloadHash},
      ${params.status}::"WebhookProcessingStatus",
      ${params.processingError ?? null},
      clock_timestamp()
    )
    ON CONFLICT (provider_event_id) DO NOTHING
    RETURNING id
  `;

  return rows[0]?.id ?? null;
}

async function recordTerminalWebhookEvent(params: {
  providerEventId: string;
  eventType: string;
  payloadHash: string;
  status: WebhookProcessingStatus;
  processingError?: string | null;
}): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const claimedId = await claimWebhookEvent(tx, params);
    return claimedId !== null;
  });
}

/**
 * Processes an incoming Razorpay webhook safely:
 *   1. Validates event-id header and raw-body HMAC-SHA256 signature.
 *   2. Parses JSON and validates envelope with Zod.
 *   3. Records unsupported event types as IGNORED.
 *   4. Fetches latest payment state from Razorpay OUTSIDE any DB transaction
 *      (protects against out-of-order / stale notifications).
 *   5. Opens ONE PostgreSQL transaction that atomically claims PaymentWebhookEvent
 *      and invokes processVerifiedProviderPayment() with the exact same `tx`.
 *   6. Records unmappable/conflicting verified states (e.g. `refunded` or unknown order)
 *      as REQUIRES_RECONCILIATION and returns 200 to stop endless retries.
 *
 * Canonical lock order inside the transaction:
 *   1. payment_webhook_events claim
 *   2. bookings (FOR UPDATE)
 *   3. payment_attempts (FOR UPDATE)
 *   4. payment_transactions (FOR UPDATE)
 *   5. show_seats (ORDER BY id ASC FOR UPDATE)
 */
export async function handleRazorpayWebhook(params: {
  rawBody: Buffer;
  signatureHeader: string | undefined;
  eventIdHeader: string | undefined;
  client?: RazorpayClient;
  webhookSecret?: string;
  processor?: PaymentProcessorFn;
  seatEventPublisher?: SeatEventPublisher;
}): Promise<WebhookHandlingResult> {
  const { rawBody, signatureHeader, eventIdHeader } = params;
  const { webhookSecret } = resolveWebhookDependencies({
    client: params.client,
    webhookSecret: params.webhookSecret,
  });

  const eventIdParsed = eventIdHeaderSchema.safeParse(eventIdHeader);
  if (!eventIdParsed.success) {
    return {
      status: 400,
      body: {
        error: 'MISSING_WEBHOOK_EVENT_ID',
        message: eventIdParsed.error.issues[0]?.message ?? 'x-razorpay-event-id header is required.',
      },
    };
  }
  const providerEventId = eventIdParsed.data;

  if (
    !signatureHeader ||
    !verifyRazorpayWebhookSignature({
      rawBody,
      signature: signatureHeader,
      webhookSecret,
    })
  ) {
    return {
      status: 400,
      body: {
        error: 'INVALID_WEBHOOK_SIGNATURE',
        message: 'Webhook signature verification failed.',
      },
    };
  }

  const payloadHash = sha256Hex(rawBody);

  let decodedJson: unknown;
  try {
    decodedJson = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return {
      status: 400,
      body: {
        error: 'INVALID_WEBHOOK_PAYLOAD',
        message: 'Webhook payload is not valid JSON.',
      },
    };
  }

  const envelopeParsed = webhookEnvelopeSchema.safeParse(decodedJson);
  if (!envelopeParsed.success) {
    return {
      status: 400,
      body: {
        error: 'INVALID_WEBHOOK_PAYLOAD',
        message: 'Webhook envelope is missing a valid event type.',
      },
    };
  }

  const eventType = envelopeParsed.data.event;

  if (SUPPORTED_REFUND_EVENTS.has(eventType)) {
    return handleRefundWebhookEvent({
      providerEventId,
      eventType,
      payloadHash,
      payload: envelopeParsed.data.payload,
    });
  }

  if (!SUPPORTED_PAYMENT_EVENTS.has(eventType)) {
    const inserted = await recordTerminalWebhookEvent({
      providerEventId,
      eventType,
      payloadHash,
      status: 'IGNORED',
    });
    return {
      status: 200,
      body: {
        outcome: inserted ? 'IGNORED' : 'DUPLICATE_EVENT',
        eventType,
      },
    };
  }

  const paymentPayloadParsed = paymentEventPayloadSchema.safeParse(envelopeParsed.data.payload);
  if (!paymentPayloadParsed.success) {
    return {
      status: 400,
      body: {
        error: 'INVALID_WEBHOOK_PAYLOAD',
        message: 'Payment webhook payload is missing required payment entity fields.',
      },
    };
  }

  const eventEntity = paymentPayloadParsed.data.payment.entity;

  // Lookup local PaymentAttempt by unique providerOrderId (read-only, outside transaction).
  const attempt = await prisma.paymentAttempt.findUnique({
    where: { providerOrderId: eventEntity.order_id },
    select: {
      id: true,
      bookingId: true,
      providerOrderId: true,
      amountMinor: true,
      currencyCode: true,
      booking: {
        select: {
          showtimeId: true,
        },
      },
    },
  });

  if (!attempt || !attempt.providerOrderId) {
    const inserted = await recordTerminalWebhookEvent({
      providerEventId,
      eventType,
      payloadHash,
      status: 'REQUIRES_RECONCILIATION',
      processingError: 'UNKNOWN_LOCAL_ORDER: Signed payment event references an unknown order.',
    });
    return {
      status: 200,
      body: {
        outcome: inserted ? 'REQUIRES_RECONCILIATION' : 'DUPLICATE_EVENT',
        reason: 'UNKNOWN_LOCAL_ORDER',
      },
    };
  }

  // Independently fetch the latest payment state from Razorpay OUTSIDE any DB transaction.
  const providerClient = resolveProviderClient(params.client);
  let fetchedPayment: RazorpayPayment;
  try {
    fetchedPayment = await providerClient.fetchPayment(eventEntity.id);
  } catch {
    // Return non-2xx WITHOUT committing PaymentWebhookEvent so Razorpay retries.
    return {
      status: 503,
      body: {
        error: 'WEBHOOK_PROVIDER_FETCH_FAILED',
        message: 'Unable to fetch latest payment state from provider. Please retry.',
      },
    };
  }

  // Cross-check signed event entity against independently fetched payment & local order.
  if (fetchedPayment.id !== eventEntity.id) {
    const inserted = await recordTerminalWebhookEvent({
      providerEventId,
      eventType,
      payloadHash,
      status: 'REQUIRES_RECONCILIATION',
      processingError: 'PAYMENT_ID_MISMATCH: Provider returned a different payment ID.',
    });
    return {
      status: 200,
      body: {
        outcome: inserted ? 'REQUIRES_RECONCILIATION' : 'DUPLICATE_EVENT',
        reason: 'PAYMENT_ID_MISMATCH',
      },
    };
  }

  if (
    eventEntity.amount !== undefined &&
    eventEntity.amount !== fetchedPayment.amount
  ) {
    const inserted = await recordTerminalWebhookEvent({
      providerEventId,
      eventType,
      payloadHash,
      status: 'REQUIRES_RECONCILIATION',
      processingError: 'SIGNED_EVENT_AMOUNT_CONFLICT: Event amount disagrees with fetched payment.',
    });
    return {
      status: 200,
      body: {
        outcome: inserted ? 'REQUIRES_RECONCILIATION' : 'DUPLICATE_EVENT',
        reason: 'SIGNED_EVENT_AMOUNT_CONFLICT',
      },
    };
  }

  if (
    eventEntity.currency !== undefined &&
    eventEntity.currency !== fetchedPayment.currency
  ) {
    const inserted = await recordTerminalWebhookEvent({
      providerEventId,
      eventType,
      payloadHash,
      status: 'REQUIRES_RECONCILIATION',
      processingError:
        'SIGNED_EVENT_CURRENCY_CONFLICT: Event currency disagrees with fetched payment.',
    });
    return {
      status: 200,
      body: {
        outcome: inserted ? 'REQUIRES_RECONCILIATION' : 'DUPLICATE_EVENT',
        reason: 'SIGNED_EVENT_CURRENCY_CONFLICT',
      },
    };
  }

  const processPayment = params.processor ?? processVerifiedProviderPayment;

  // Single atomic transaction: claim webhook event + execute payment/booking state transition.
  // Any thrown error rolls back BOTH the event claim and all business changes.
  const txResult = await prisma.$transaction(async (tx) => {
    // Lock step 1: Webhook event claim
    const claimedEventId = await claimWebhookEvent(tx, {
      providerEventId,
      eventType,
      payloadHash,
      status: 'PROCESSED',
    });

    if (!claimedEventId) {
      return {
        status: 200,
        body: {
          outcome: 'DUPLICATE_EVENT',
          eventType,
        },
      };
    }

    // Lock steps 2-5 inside the exact same transaction client.
    const processResult = await processPayment({
      tx,
      bookingId: attempt.bookingId,
      paymentAttemptId: attempt.id,
      expectedOrderId: attempt.providerOrderId!,
      providerPayment: fetchedPayment,
    });

    const errorCode =
      typeof processResult.body.error === 'string' ? processResult.body.error : null;

    if (errorCode && RECONCILIATION_ERROR_CODES.has(errorCode)) {
      const safeMessage =
        typeof processResult.body.message === 'string'
          ? processResult.body.message
          : 'Verified payment cannot be applied automatically.';

      await tx.paymentWebhookEvent.update({
        where: { id: claimedEventId },
        data: {
          status: 'REQUIRES_RECONCILIATION',
          processingError: `${errorCode}: ${safeMessage}`,
        },
      });

      return {
        status: 200,
        body: {
          outcome: 'REQUIRES_RECONCILIATION',
          reason: errorCode,
        },
      };
    }

    return {
      status: 200,
      body: {
        outcome: 'PROCESSED',
        eventType,
        paymentOutcome: processResult.body.outcome ?? null,
      },
    };
  });

  // Emit strictly AFTER the outer transaction commits, and ONLY when a new webhook event
  // actually transitioned the booking to CONFIRMED.
  if (
    txResult.body.outcome === 'PROCESSED' &&
    txResult.body.paymentOutcome === 'CONFIRMED'
  ) {
    await emitSeatsUpdatedSafely(params.seatEventPublisher, attempt.booking.showtimeId);
  }

  return txResult;
}
