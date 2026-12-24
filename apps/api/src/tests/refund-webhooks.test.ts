import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';
import { createOrReconcilePaymentOrder } from '../modules/payments/payment-orders.service.js';
import {
  createRefundRecordForTransaction,
  processVerifiedProviderPayment,
} from '../modules/payments/payment-processing.service.js';
import { handleRazorpayWebhook } from '../modules/payments/razorpay-webhook.service.js';
import type {
  RazorpayClient,
  RazorpayOrder,
  RazorpayPayment,
  RazorpayRefund,
} from '../modules/payments/razorpay.client.js';
import { reconcileRefund } from '../modules/payments/refunds.service.js';

const app = createApp();
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const MOCK_KEY_ID = 'rzp_test_mockRefundWhKey';
const MOCK_WEBHOOK_SECRET = 'mock_refund_webhook_secret_not_real';

let organizerId = '';
let customerAId = '';
let customerAToken = '';
let venueId = '';
let showtimeId = '';
let seatIds: string[] = [];

function makeKey(label: string): string {
  return `m3-rwk-${label}-${runId}-${crypto.randomUUID()}`;
}

function makeEventId(label: string): string {
  return `evt_rf_${runId}_${label}_${crypto.randomUUID().slice(0, 8)}`;
}

function signWebhook(rawBody: Buffer, secret = MOCK_WEBHOOK_SECRET): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

function buildRefundWebhookRaw(params: {
  event: string;
  refundId: string;
  paymentId: string;
  amount?: number;
  currency?: string;
  status: 'pending' | 'processed' | 'failed';
  receipt?: string | null;
  notes?: Record<string, string>;
}): Buffer {
  const payload = {
    event: params.event,
    payload: {
      refund: {
        entity: {
          id: params.refundId,
          payment_id: params.paymentId,
          amount: params.amount ?? 200000,
          currency: params.currency ?? 'INR',
          status: params.status,
          ...(params.receipt !== undefined ? { receipt: params.receipt } : {}),
          ...(params.notes ? { notes: params.notes } : {}),
        },
      },
    },
  };
  // Deliberately include spacing to verify raw-byte HMAC works untouched.
  return Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
}

function makeOrder(id: string, receipt: string, amount = 200000): RazorpayOrder {
  return {
    entity: 'order',
    id,
    amount,
    amount_paid: 0,
    amount_due: amount,
    currency: 'INR',
    receipt,
    status: 'created',
    created_at: Math.floor(Date.now() / 1000),
  };
}

function makePayment(id: string, orderId: string, amount = 200000): RazorpayPayment {
  return {
    entity: 'payment',
    id,
    order_id: orderId,
    amount,
    currency: 'INR',
    status: 'captured',
    captured: true,
    created_at: Math.floor(Date.now() / 1000),
  };
}

function makeRemoteRefund(
  overrides: Partial<RazorpayRefund> & { id: string; payment_id: string },
): RazorpayRefund {
  return {
    entity: 'refund',
    amount: 200000,
    currency: 'INR',
    status: 'pending',
    created_at: Math.floor(Date.now() / 1000),
    ...overrides,
  };
}

function createMockClient(overrides?: Partial<RazorpayClient>): RazorpayClient {
  return {
    createOrder: vi.fn<RazorpayClient['createOrder']>().mockImplementation(async (input) =>
      makeOrder(`order_${runId}_${crypto.randomUUID().slice(0, 8)}`, input.receipt, input.amountMinor),
    ),
    fetchPayment: vi.fn<RazorpayClient['fetchPayment']>(),
    fetchOrdersByReceipt: vi.fn<RazorpayClient['fetchOrdersByReceipt']>().mockResolvedValue([]),
    createRefund: vi.fn<RazorpayClient['createRefund']>(),
    fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockResolvedValue([]),
    ...overrides,
  };
}

async function createCapturedTransaction(seatIndex: number, label: string) {
  const holdRes = await request(app)
    .post(`/api/shows/${showtimeId}/holds`)
    .set('Authorization', `Bearer ${customerAToken}`)
    .set('Idempotency-Key', makeKey(`hold-${label}`))
    .send({ seatIds: [seatIds[seatIndex]] });
  expect(holdRes.status).toBe(201);
  const booking = holdRes.body.booking as { id: string };

  const orderRes = await createOrReconcilePaymentOrder({
    userId: customerAId,
    bookingId: booking.id,
    idempotencyKey: makeKey(`order-${label}`),
    client: createMockClient(),
    keyId: MOCK_KEY_ID,
  });
  expect(orderRes.status).toBe(201);
  const attempt = (
    orderRes.body as { paymentAttempt: { id: string; providerOrderId: string } }
  ).paymentAttempt;

  const payId = `pay_${runId}_${label}`;
  await processVerifiedProviderPayment({
    bookingId: booking.id,
    paymentAttemptId: attempt.id,
    expectedOrderId: attempt.providerOrderId,
    providerPayment: makePayment(payId, attempt.providerOrderId, 200000),
  });

  const txRow = await prisma.paymentTransaction.findUniqueOrThrow({
    where: { providerPaymentId: payId },
  });
  return { booking, attempt, txRow, payId };
}

async function createPendingRefund(txId: string, amountMinor = 200000) {
  return prisma.$transaction((tx) =>
    createRefundRecordForTransaction(tx, {
      paymentTransactionId: txId,
      amountMinor,
      currencyCode: 'INR',
      reason: 'REFUND_WEBHOOK_TEST',
      idempotencyKey: makeKey('refund'),
    }),
  );
}

beforeAll(async () => {
  const organizer = await prisma.user.create({
    data: {
      name: 'Refund Webhook Organizer',
      email: `m3-rwk-org-${runId}@stagecraft.local`,
      passwordHash: await hashPassword('RefundWhOrg!123'),
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const regA = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Customer Refund Wh A',
      email: `m3-rwk-a-${runId}@stagecraft.local`,
      password: 'CustRefundWhAlpha!123',
    });
  customerAId = regA.body.user.id as string;
  customerAToken = regA.body.accessToken as string;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Refund Wh Hall ${runId}`,
      city: 'Bengaluru',
      address: 'Koramangala, Bengaluru',
    },
  });
  venueId = venue.id;

  const seats = await Promise.all(
    Array.from({ length: 12 }, (_, idx) =>
      prisma.seat.create({
        data: {
          venueId,
          section: 'Orchestra',
          rowLabel: 'A',
          seatNumber: String(idx + 1),
          x: 100 + idx * 35,
          y: 140,
          isAccessible: false,
        },
      }),
    ),
  );
  seatIds = seats.map((s) => s.id);

  const event = await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: `refund-wh-event-${runId}`,
      title: 'Refund Webhook Symphony',
      category: 'Classical & Jazz',
      description: 'Tests Razorpay refund webhooks, idempotency, and race protection.',
      status: 'PUBLISHED',
    },
  });

  const showtime = await prisma.showtime.create({
    data: {
      eventId: event.id,
      startsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });
  showtimeId = showtime.id;

  await prisma.showSeat.createMany({
    data: seats.map((seat) => ({
      showtimeId,
      seatId: seat.id,
      priceMinor: 200000,
      currencyCode: 'INR',
      status: 'AVAILABLE',
    })),
  });
});

afterAll(async () => {
  await prisma.paymentWebhookEvent.deleteMany({
    where: { providerEventId: { startsWith: `evt_rf_${runId}` } },
  });
  if (showtimeId) {
    await prisma.refund.deleteMany({
      where: { paymentTransaction: { paymentAttempt: { booking: { showtimeId } } } },
    });
    await prisma.paymentTransaction.deleteMany({
      where: { paymentAttempt: { booking: { showtimeId } } },
    });
    await prisma.paymentAttempt.deleteMany({
      where: { booking: { showtimeId } },
    });
    await prisma.bookingItem.deleteMany({
      where: { booking: { showtimeId } },
    });
    await prisma.showSeat.deleteMany({ where: { showtimeId } });
    await prisma.booking.deleteMany({ where: { showtimeId } });
  }
  if (venueId) {
    await prisma.event.deleteMany({ where: { venueId } });
    await prisma.venue.deleteMany({ where: { id: venueId } });
  }
  const userIds = [organizerId, customerAId].filter(Boolean);
  if (userIds.length > 0) {
    await prisma.idempotencyKey.deleteMany({ where: { userId: { in: userIds } } });
  }
  await prisma.user.deleteMany({
    where: { email: { startsWith: 'm3-rwk-' } },
  });
  await disconnectPrisma();
});

describe('M3 Real Payments Step 2G — Refund Completion Webhooks', () => {
  it('handles refund.created (pending & processed), refund.processed, refund.failed, and ignores refund.speed_changed', async () => {
    // 1. refund.created with pending status before providerRefundId is saved (matched via receipt)
    const c1 = await createCapturedTransaction(0, 'created-pending');
    const r1 = await createPendingRefund(c1.txRow.id, 200000);
    const rfnd1 = `rfnd_${runId}_c1`;

    const createdPendingRaw = buildRefundWebhookRaw({
      event: 'refund.created',
      refundId: rfnd1,
      paymentId: c1.payId,
      status: 'pending',
      receipt: r1.id,
    });
    const res1 = await handleRazorpayWebhook({
      rawBody: createdPendingRaw,
      signatureHeader: signWebhook(createdPendingRaw),
      eventIdHeader: makeEventId('created-pending'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(res1.status).toBe(200);
    expect(res1.body.outcome).toBe('PROCESSED');

    const dbR1 = await prisma.refund.findUniqueOrThrow({ where: { id: r1.id } });
    expect(dbR1.status).toBe('PROCESSING');
    expect(dbR1.providerRefundId).toBe(rfnd1);
    expect(dbR1.processedAt).toBeNull();

    // 2. refund.processed transitions PROCESSING -> PROCESSED (keeps PaymentTransaction CAPTURED)
    const processedRaw = buildRefundWebhookRaw({
      event: 'refund.processed',
      refundId: rfnd1,
      paymentId: c1.payId,
      status: 'processed',
      receipt: r1.id,
    });
    const res2 = await handleRazorpayWebhook({
      rawBody: processedRaw,
      signatureHeader: signWebhook(processedRaw),
      eventIdHeader: makeEventId('processed'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(res2.status).toBe(200);
    expect(res2.body.refundOutcome).toBe('PROCESSED');
    const dbR1Done = await prisma.refund.findUniqueOrThrow({ where: { id: r1.id } });
    expect(dbR1Done.status).toBe('PROCESSED');
    expect(dbR1Done.processedAt).toBeInstanceOf(Date);
    expect(
      (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: c1.txRow.id } })).status,
    ).toBe('CAPTURED');

    // 3. refund.created carrying processed status directly (matched via notes.stagecraftRefundId)
    const c2 = await createCapturedTransaction(1, 'created-processed');
    const r2 = await createPendingRefund(c2.txRow.id, 200000);
    const rfnd2 = `rfnd_${runId}_c2`;

    const createdProcessedRaw = buildRefundWebhookRaw({
      event: 'refund.created',
      refundId: rfnd2,
      paymentId: c2.payId,
      status: 'processed',
      notes: { stagecraftRefundId: r2.id },
    });
    const res3 = await handleRazorpayWebhook({
      rawBody: createdProcessedRaw,
      signatureHeader: signWebhook(createdProcessedRaw),
      eventIdHeader: makeEventId('created-processed'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(res3.status).toBe(200);
    expect(
      (await prisma.refund.findUniqueOrThrow({ where: { id: r2.id } })).status,
    ).toBe('PROCESSED');

    // 4. refund.failed transitions PROCESSING -> FAILED
    const c3 = await createCapturedTransaction(2, 'failed');
    const r3 = await createPendingRefund(c3.txRow.id, 200000);
    const rfnd3 = `rfnd_${runId}_c3`;
    await prisma.refund.update({
      where: { id: r3.id },
      data: { status: 'PROCESSING', providerRefundId: rfnd3 },
    });
    const failedRaw = buildRefundWebhookRaw({
      event: 'refund.failed',
      refundId: rfnd3,
      paymentId: c3.payId,
      status: 'failed',
    });
    const res4 = await handleRazorpayWebhook({
      rawBody: failedRaw,
      signatureHeader: signWebhook(failedRaw),
      eventIdHeader: makeEventId('failed'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(res4.status).toBe(200);
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: r3.id } })).status).toBe('FAILED');

    // 5. refund.speed_changed is IGNORED without modifying refund state
    const speedEvtId = makeEventId('speed-changed');
    const speedRaw = Buffer.from(
      JSON.stringify({ event: 'refund.speed_changed', payload: { refund: { entity: { id: rfnd1 } } } }),
      'utf8',
    );
    const res5 = await handleRazorpayWebhook({
      rawBody: speedRaw,
      signatureHeader: signWebhook(speedRaw),
      eventIdHeader: speedEvtId,
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(res5.status).toBe(200);
    expect(res5.body.outcome).toBe('IGNORED');
    expect(
      (await prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { providerEventId: speedEvtId } }))
        .status,
    ).toBe('IGNORED');
  });

  it('deduplicates duplicate refund event delivery and rejects invalid signature', async () => {
    const c = await createCapturedTransaction(3, 'dedup-sig');
    const r = await createPendingRefund(c.txRow.id, 200000);
    const rfnd = `rfnd_${runId}_dedup`;
    const evtId = makeEventId('dedup');
    const raw = buildRefundWebhookRaw({
      event: 'refund.processed',
      refundId: rfnd,
      paymentId: c.payId,
      status: 'processed',
      receipt: r.id,
    });

    const badSig = await handleRazorpayWebhook({
      rawBody: raw,
      signatureHeader: signWebhook(raw, 'wrong_secret'),
      eventIdHeader: evtId,
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(badSig.status).toBe(400);
    expect(badSig.body.error).toBe('INVALID_WEBHOOK_SIGNATURE');

    const first = await handleRazorpayWebhook({
      rawBody: raw,
      signatureHeader: signWebhook(raw),
      eventIdHeader: evtId,
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(first.status).toBe(200);
    expect(first.body.outcome).toBe('PROCESSED');

    const dup = await handleRazorpayWebhook({
      rawBody: raw,
      signatureHeader: signWebhook(raw),
      eventIdHeader: evtId,
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(dup.status).toBe(200);
    expect(dup.body.outcome).toBe('DUPLICATE_EVENT');
  });

  it('records REQUIRES_RECONCILIATION for mismatched payment ID, refund ID, amount, currency, unmatched, and ambiguous events', async () => {
    const c = await createCapturedTransaction(4, 'mismatch');
    const r1 = await createPendingRefund(c.txRow.id, 100000);
    const r2 = await createPendingRefund(c.txRow.id, 100000);
    const rfnd1 = `rfnd_${runId}_m1`;
    await prisma.refund.update({
      where: { id: r1.id },
      data: { status: 'PROCESSING', providerRefundId: rfnd1 },
    });

    const cases: Array<{ label: string; raw: Buffer; expectedReason: string }> = [
      {
        label: 'bad-payment',
        raw: buildRefundWebhookRaw({
          event: 'refund.processed',
          refundId: rfnd1,
          paymentId: 'pay_wrong',
          amount: 100000,
          status: 'processed',
        }),
        expectedReason: 'REFUND_PAYMENT_ID_MISMATCH',
      },
      {
        label: 'bad-refund-id',
        raw: buildRefundWebhookRaw({
          event: 'refund.processed',
          refundId: `rfnd_${runId}_other`,
          paymentId: c.payId,
          amount: 100000,
          status: 'processed',
          receipt: r1.id,
        }),
        expectedReason: 'REFUND_ID_CONFLICT',
      },
      {
        label: 'bad-amount',
        raw: buildRefundWebhookRaw({
          event: 'refund.processed',
          refundId: rfnd1,
          paymentId: c.payId,
          amount: 50000,
          status: 'processed',
        }),
        expectedReason: 'REFUND_AMOUNT_MISMATCH',
      },
      {
        label: 'bad-currency',
        raw: buildRefundWebhookRaw({
          event: 'refund.processed',
          refundId: rfnd1,
          paymentId: c.payId,
          amount: 100000,
          currency: 'USD',
          status: 'processed',
        }),
        expectedReason: 'REFUND_CURRENCY_MISMATCH',
      },
      {
        label: 'unmatched',
        raw: buildRefundWebhookRaw({
          event: 'refund.processed',
          refundId: `rfnd_${runId}_ghost`,
          paymentId: c.payId,
          amount: 100000,
          status: 'processed',
        }),
        expectedReason: 'UNMATCHED_LOCAL_REFUND',
      },
      {
        label: 'ambiguous',
        raw: buildRefundWebhookRaw({
          event: 'refund.processed',
          refundId: rfnd1, // points to r1
          paymentId: c.payId,
          amount: 100000,
          status: 'processed',
          receipt: r2.id, // points to r2!
        }),
        expectedReason: 'AMBIGUOUS_LOCAL_REFUND',
      },
    ];

    for (const tc of cases) {
      const evtId = makeEventId(tc.label);
      const res = await handleRazorpayWebhook({
        rawBody: tc.raw,
        signatureHeader: signWebhook(tc.raw),
        eventIdHeader: evtId,
        webhookSecret: MOCK_WEBHOOK_SECRET,
      });
      expect(res.status).toBe(200);
      expect(res.body.outcome).toBe('REQUIRES_RECONCILIATION');
      expect(res.body.reason).toBe(tc.expectedReason);

      const dbEvt = await prisma.paymentWebhookEvent.findUniqueOrThrow({
        where: { providerEventId: evtId },
      });
      expect(dbEvt.status).toBe('REQUIRES_RECONCILIATION');
    }

    // Neither refund was mutated
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: r1.id } })).status).toBe('PROCESSING');
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: r2.id } })).status).toBe('PENDING');
  });

  it('protects terminal states from stale refund.created and flags conflicting terminal states', async () => {
    const c = await createCapturedTransaction(5, 'terminal-protect');
    const r = await createPendingRefund(c.txRow.id, 200000);
    const rfnd = `rfnd_${runId}_term`;

    // Advance to PROCESSED
    const processedRaw = buildRefundWebhookRaw({
      event: 'refund.processed',
      refundId: rfnd,
      paymentId: c.payId,
      status: 'processed',
      receipt: r.id,
    });
    await handleRazorpayWebhook({
      rawBody: processedRaw,
      signatureHeader: signWebhook(processedRaw),
      eventIdHeader: makeEventId('term-proc'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });

    // Out-of-order stale refund.created (pending) must NOT regress PROCESSED
    const staleRaw = buildRefundWebhookRaw({
      event: 'refund.created',
      refundId: rfnd,
      paymentId: c.payId,
      status: 'pending',
      receipt: r.id,
    });
    const staleRes = await handleRazorpayWebhook({
      rawBody: staleRaw,
      signatureHeader: signWebhook(staleRaw),
      eventIdHeader: makeEventId('term-stale'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(staleRes.status).toBe(200);
    expect(staleRes.body.refundOutcome).toBe('STALE_EVENT_IGNORED');
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('PROCESSED');

    // Conflicting terminal state (refund.failed after PROCESSED) -> REQUIRES_RECONCILIATION
    const conflictEvtId = makeEventId('term-conflict');
    const conflictRaw = buildRefundWebhookRaw({
      event: 'refund.failed',
      refundId: rfnd,
      paymentId: c.payId,
      status: 'failed',
      receipt: r.id,
    });
    const conflictRes = await handleRazorpayWebhook({
      rawBody: conflictRaw,
      signatureHeader: signWebhook(conflictRaw),
      eventIdHeader: conflictEvtId,
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(conflictRes.status).toBe(200);
    expect(conflictRes.body.outcome).toBe('REQUIRES_RECONCILIATION');
    expect(conflictRes.body.reason).toBe('CONFLICTING_TERMINAL_REFUND_STATUS');
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('PROCESSED');
  });

  it('prevents concurrent stale worker reconciliation from overwriting a newer webhook PROCESSED state', async () => {
    const c = await createCapturedTransaction(6, 'wh-vs-worker');
    const r = await createPendingRefund(c.txRow.id, 200000);
    const rfnd = `rfnd_${runId}_race`;
    await prisma.refund.update({
      where: { id: r.id },
      data: { status: 'PROCESSING', providerRefundId: rfnd },
    });

    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    let fetchStarted!: () => void;
    const fetchStartedPromise = new Promise<void>((resolve) => {
      fetchStarted = resolve;
    });

    const staleWorkerClient = createMockClient({
      fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockImplementation(
        async () => {
          fetchStarted();
          await fetchGate;
          return [
            makeRemoteRefund({
              id: rfnd,
              payment_id: c.payId,
              amount: 200000,
              status: 'pending',
            }),
          ];
        },
      ),
    });

    const workerPromise = reconcileRefund({ refundId: r.id, client: staleWorkerClient });
    await fetchStartedPromise;

    // Webhook arrives while worker fetch is paused and marks refund PROCESSED.
    const whRaw = buildRefundWebhookRaw({
      event: 'refund.processed',
      refundId: rfnd,
      paymentId: c.payId,
      status: 'processed',
      receipt: r.id,
    });
    const whRes = await handleRazorpayWebhook({
      rawBody: whRaw,
      signatureHeader: signWebhook(whRaw),
      eventIdHeader: makeEventId('race-wh'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(whRes.status).toBe(200);
    expect(whRes.body.refundOutcome).toBe('PROCESSED');

    // Release stale worker reconciliation -> must NOT overwrite PROCESSED.
    releaseFetch();
    const workerRes = await workerPromise;
    expect(workerRes.status).toBe(200);
    expect(workerRes.body.staleSkipped).toBe(true);
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('PROCESSED');
  });
});
