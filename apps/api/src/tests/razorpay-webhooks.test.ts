import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';
import { createOrReconcilePaymentOrder } from '../modules/payments/payment-orders.service.js';
import { handleRazorpayWebhook } from '../modules/payments/razorpay-webhook.service.js';
import {
  RazorpayNetworkError,
  type RazorpayClient,
  type RazorpayOrder,
  type RazorpayPayment,
} from '../modules/payments/razorpay.client.js';

const app = createApp();
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const MOCK_KEY_ID = 'rzp_test_mockWebhookKey';
const MOCK_WEBHOOK_SECRET = 'mock_webhook_signing_secret_not_real';

let organizerId = '';
let customerAId = '';
let customerAToken = '';
let venueId = '';
let showtimeId = '';
let seatIds: string[] = [];

function makeKey(label: string): string {
  return `m3-wh-${label}-${runId}-${crypto.randomUUID()}`;
}

function makeEventId(label: string): string {
  return `evt_${runId}_${label}_${crypto.randomUUID().slice(0, 8)}`;
}

function signWebhook(rawBody: Buffer, secret = MOCK_WEBHOOK_SECRET): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

function buildPaymentWebhookRaw(params: {
  event: string;
  paymentId: string;
  orderId: string;
  amount?: number;
  currency?: string;
  status?: string;
}): Buffer {
  // Include extra whitespace intentionally to verify raw-body signing works untouched.
  const json = `{ "event": "${params.event}", "payload": { "payment": { "entity": { "id": "${params.paymentId}", "order_id": "${params.orderId}", "amount": ${params.amount ?? 200000}, "currency": "${params.currency ?? 'INR'}", "status": "${params.status ?? 'captured'}" } } } }`;
  return Buffer.from(json, 'utf8');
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

function makePayment(
  overrides: Partial<RazorpayPayment> & { id: string; order_id: string },
): RazorpayPayment {
  return {
    entity: 'payment',
    amount: 200000,
    currency: 'INR',
    status: 'captured',
    captured: true,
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

async function createHoldAndOrder(targetSeatIds: string[]) {
  const holdRes = await request(app)
    .post(`/api/shows/${showtimeId}/holds`)
    .set('Authorization', `Bearer ${customerAToken}`)
    .set('Idempotency-Key', makeKey('hold'))
    .send({ seatIds: targetSeatIds });
  expect(holdRes.status).toBe(201);
  const booking = holdRes.body.booking as { id: string; totalMinor: number };

  const orderRes = await createOrReconcilePaymentOrder({
    userId: customerAId,
    bookingId: booking.id,
    idempotencyKey: makeKey('order'),
    client: createMockClient(),
    keyId: MOCK_KEY_ID,
  });
  expect(orderRes.status).toBe(201);
  const attempt = (
    orderRes.body as {
      paymentAttempt: { id: string; providerOrderId: string; amountMinor: number };
    }
  ).paymentAttempt;

  return { booking, attempt };
}

beforeAll(async () => {
  const organizer = await prisma.user.create({
    data: {
      name: 'Webhook Organizer',
      email: `m3-wh-org-${runId}@stagecraft.local`,
      passwordHash: await hashPassword('WebhookOrg!123'),
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const regA = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Customer Webhook A',
      email: `m3-wh-a-${runId}@stagecraft.local`,
      password: 'CustWebhookAlpha!123',
    });
  customerAId = regA.body.user.id as string;
  customerAToken = regA.body.accessToken as string;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Webhook Hall ${runId}`,
      city: 'Bengaluru',
      address: 'Church Street, Bengaluru',
    },
  });
  venueId = venue.id;

  const seats = await Promise.all(
    Array.from({ length: 14 }, (_, idx) =>
      prisma.seat.create({
        data: {
          venueId,
          section: 'Orchestra',
          rowLabel: 'A',
          seatNumber: String(idx + 1),
          x: 100 + idx * 35,
          y: 140,
          isAccessible: idx === 0,
        },
      }),
    ),
  );
  seatIds = seats.map((s) => s.id);

  const event = await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: `webhook-event-${runId}`,
      title: 'Webhook Symphony',
      category: 'Classical & Jazz',
      description: 'Tests Razorpay webhooks, deduplication, reconciliation, and rollbacks.',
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
    where: { providerEventId: { startsWith: `evt_${runId}` } },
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
    where: { email: { startsWith: 'm3-wh-' } },
  });
  await disconnectPrisma();
});

describe('M3 Real Payments Step 2D — Razorpay Webhook Handler', () => {
  it('route mounts before express.json(), accepts raw bodies without auth, and normal JSON routes keep working', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);

    // Webhook route does not require customer auth (fails with config error if unset, or 400 validation)
    const rawRes = await request(app)
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .send('{"event":"payment.captured"}');
    expect([400, 500]).toContain(rawRes.status);
  });

  it('rejects missing event ID, invalid signature, and malformed payload without persisting events', async () => {
    const validRaw = buildPaymentWebhookRaw({
      event: 'payment.captured',
      paymentId: `pay_${runId}_bad`,
      orderId: 'order_none',
    });

    const missingId = await handleRazorpayWebhook({
      rawBody: validRaw,
      signatureHeader: signWebhook(validRaw),
      eventIdHeader: undefined,
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(missingId.status).toBe(400);
    expect(missingId.body.error).toBe('MISSING_WEBHOOK_EVENT_ID');

    const badSig = await handleRazorpayWebhook({
      rawBody: validRaw,
      signatureHeader: signWebhook(validRaw, 'wrong_secret'),
      eventIdHeader: makeEventId('bad-sig'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(badSig.status).toBe(400);
    expect(badSig.body.error).toBe('INVALID_WEBHOOK_SIGNATURE');

    const malformedJson = Buffer.from('{not-json', 'utf8');
    const badJson = await handleRazorpayWebhook({
      rawBody: malformedJson,
      signatureHeader: signWebhook(malformedJson),
      eventIdHeader: makeEventId('bad-json'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(badJson.status).toBe(400);
    expect(badJson.body.error).toBe('INVALID_WEBHOOK_PAYLOAD');
  });

  it('records unknown event types as IGNORED and acknowledges with 200', async () => {
    const eventId = makeEventId('unknown');
    const rawBody = Buffer.from(JSON.stringify({ event: 'order.paid', payload: {} }), 'utf8');

    const res = await handleRazorpayWebhook({
      rawBody,
      signatureHeader: signWebhook(rawBody),
      eventIdHeader: eventId,
      webhookSecret: MOCK_WEBHOOK_SECRET,
    });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('IGNORED');

    const row = await prisma.paymentWebhookEvent.findUniqueOrThrow({
      where: { providerEventId: eventId },
    });
    expect(row.status).toBe('IGNORED');
    expect(row.processedAt).toBeInstanceOf(Date);
  });

  it('handles authorized -> captured progression and delayed payment.failed after capture', async () => {
    const { booking, attempt } = await createHoldAndOrder([seatIds[0]]);
    const payId = `pay_${runId}_flow`;

    // 1. payment.authorized -> stays PENDING_HOLD
    const authRaw = buildPaymentWebhookRaw({
      event: 'payment.authorized',
      paymentId: payId,
      orderId: attempt.providerOrderId,
      status: 'authorized',
    });
    const authRes = await handleRazorpayWebhook({
      rawBody: authRaw,
      signatureHeader: signWebhook(authRaw),
      eventIdHeader: makeEventId('auth'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
      client: createMockClient({
        fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
          makePayment({
            id: payId,
            order_id: attempt.providerOrderId,
            status: 'authorized',
            captured: false,
          }),
        ),
      }),
    });
    expect(authRes.status).toBe(200);
    expect(authRes.body.paymentOutcome).toBe('PAYMENT_PENDING_CAPTURE');
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe(
      'PENDING_HOLD',
    );

    // 2. payment.captured -> confirms atomically
    const capRaw = buildPaymentWebhookRaw({
      event: 'payment.captured',
      paymentId: payId,
      orderId: attempt.providerOrderId,
      status: 'captured',
    });
    const capRes = await handleRazorpayWebhook({
      rawBody: capRaw,
      signatureHeader: signWebhook(capRaw),
      eventIdHeader: makeEventId('cap'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
      client: createMockClient({
        fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
          makePayment({ id: payId, order_id: attempt.providerOrderId, status: 'captured', captured: true }),
        ),
      }),
    });
    expect(capRes.status).toBe(200);
    expect(capRes.body.paymentOutcome).toBe('CONFIRMED');
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe(
      'CONFIRMED',
    );

    // 3. Delayed payment.failed arrives AFTER capture -> latest provider state is CAPTURED -> no regression
    const delayedFailRaw = buildPaymentWebhookRaw({
      event: 'payment.failed',
      paymentId: payId,
      orderId: attempt.providerOrderId,
      status: 'failed',
    });
    const failRes = await handleRazorpayWebhook({
      rawBody: delayedFailRaw,
      signatureHeader: signWebhook(delayedFailRaw),
      eventIdHeader: makeEventId('delayed-fail'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
      client: createMockClient({
        fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
          makePayment({ id: payId, order_id: attempt.providerOrderId, status: 'captured', captured: true }),
        ),
      }),
    });
    expect(failRes.status).toBe(200);
    expect(failRes.body.paymentOutcome).toBe('ALREADY_CONFIRMED');
    expect(
      (await prisma.paymentTransaction.findUniqueOrThrow({ where: { providerPaymentId: payId } }))
        .status,
    ).toBe('CAPTURED');
  });

  it('deduplicates same event ID (sequential & concurrent) and different event IDs for same payment', async () => {
    const { booking, attempt } = await createHoldAndOrder([seatIds[1]]);
    const payId = `pay_${runId}_dedup`;
    const eventId = makeEventId('dup-same');
    const rawBody = buildPaymentWebhookRaw({
      event: 'payment.captured',
      paymentId: payId,
      orderId: attempt.providerOrderId,
    });
    const sig = signWebhook(rawBody);
    const client = createMockClient({
      fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
        makePayment({ id: payId, order_id: attempt.providerOrderId }),
      ),
    });

    // 5-way concurrent delivery of the exact same event ID
    const concResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        handleRazorpayWebhook({
          rawBody,
          signatureHeader: sig,
          eventIdHeader: eventId,
          webhookSecret: MOCK_WEBHOOK_SECRET,
          client,
        }),
      ),
    );
    expect(concResults.filter((r) => r.body.outcome === 'PROCESSED')).toHaveLength(1);
    expect(concResults.filter((r) => r.body.outcome === 'DUPLICATE_EVENT')).toHaveLength(4);

    // Sequential replay of same event ID
    const replay = await handleRazorpayWebhook({
      rawBody,
      signatureHeader: sig,
      eventIdHeader: eventId,
      webhookSecret: MOCK_WEBHOOK_SECRET,
      client,
    });
    expect(replay.status).toBe(200);
    expect(replay.body.outcome).toBe('DUPLICATE_EVENT');

    // Different event ID for the same payment -> ALREADY_CONFIRMED, zero refunds
    const secondEventRes = await handleRazorpayWebhook({
      rawBody,
      signatureHeader: sig,
      eventIdHeader: makeEventId('dup-diff-evt'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
      client,
    });
    expect(secondEventRes.status).toBe(200);
    expect(secondEventRes.body.paymentOutcome).toBe('ALREADY_CONFIRMED');
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe(
      'CONFIRMED',
    );
    expect(
      await prisma.refund.count({
        where: { paymentTransaction: { paymentAttemptId: attempt.id } },
      }),
    ).toBe(0);
  });

  it('creates refunds for late capture after expiry and duplicate capture on confirmed booking', async () => {
    // Late capture after expiry
    const lateCase = await createHoldAndOrder([seatIds[2]]);
    const past = new Date(Date.now() - 10_000);
    await prisma.booking.update({ where: { id: lateCase.booking.id }, data: { expiresAt: past } });
    await prisma.showSeat.update({
      where: { showtimeId_seatId: { showtimeId, seatId: seatIds[2] } },
      data: { holdExpiresAt: past },
    });

    const latePayId = `pay_${runId}_late`;
    const lateRaw = buildPaymentWebhookRaw({
      event: 'payment.captured',
      paymentId: latePayId,
      orderId: lateCase.attempt.providerOrderId,
    });
    const lateRes = await handleRazorpayWebhook({
      rawBody: lateRaw,
      signatureHeader: signWebhook(lateRaw),
      eventIdHeader: makeEventId('late'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
      client: createMockClient({
        fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
          makePayment({ id: latePayId, order_id: lateCase.attempt.providerOrderId }),
        ),
      }),
    });
    expect(lateRes.status).toBe(200);
    expect(lateRes.body.paymentOutcome).toBe('LATE_CAPTURE_REFUND_PENDING');

    // Duplicate capture on confirmed booking
    const dupCase = await createHoldAndOrder([seatIds[3]]);
    const cap1 = `pay_${runId}_cap1`;
    const cap2 = `pay_${runId}_cap2`;

    const raw1 = buildPaymentWebhookRaw({
      event: 'payment.captured',
      paymentId: cap1,
      orderId: dupCase.attempt.providerOrderId,
    });
    await handleRazorpayWebhook({
      rawBody: raw1,
      signatureHeader: signWebhook(raw1),
      eventIdHeader: makeEventId('dup1'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
      client: createMockClient({
        fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
          makePayment({ id: cap1, order_id: dupCase.attempt.providerOrderId }),
        ),
      }),
    });

    const raw2 = buildPaymentWebhookRaw({
      event: 'payment.captured',
      paymentId: cap2,
      orderId: dupCase.attempt.providerOrderId,
    });
    const dupRes = await handleRazorpayWebhook({
      rawBody: raw2,
      signatureHeader: signWebhook(raw2),
      eventIdHeader: makeEventId('dup2'),
      webhookSecret: MOCK_WEBHOOK_SECRET,
      client: createMockClient({
        fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
          makePayment({ id: cap2, order_id: dupCase.attempt.providerOrderId }),
        ),
      }),
    });
    expect(dupRes.status).toBe(200);
    expect(dupRes.body.paymentOutcome).toBe('DUPLICATE_CAPTURE_REFUND_PENDING');
    expect(
      await prisma.refund.count({
        where: { paymentTransaction: { providerPaymentId: cap2 } },
      }),
    ).toBe(1);
  });

  it('returns 503 on provider timeout without committing event, and rolls back event claim on processing failure', async () => {
    const { booking, attempt } = await createHoldAndOrder([seatIds[4]]);
    const payId = `pay_${runId}_retry`;
    const timeoutEventId = makeEventId('timeout');
    const rawBody = buildPaymentWebhookRaw({
      event: 'payment.captured',
      paymentId: payId,
      orderId: attempt.providerOrderId,
    });

    // Provider fetch timeout -> 503, NO webhook event row committed
    const timeoutRes = await handleRazorpayWebhook({
      rawBody,
      signatureHeader: signWebhook(rawBody),
      eventIdHeader: timeoutEventId,
      webhookSecret: MOCK_WEBHOOK_SECRET,
      client: createMockClient({
        fetchPayment: vi
          .fn<RazorpayClient['fetchPayment']>()
          .mockRejectedValue(new RazorpayNetworkError('TIMEOUT', 'timed out')),
      }),
    });
    expect(timeoutRes.status).toBe(503);
    expect(
      await prisma.paymentWebhookEvent.findUnique({ where: { providerEventId: timeoutEventId } }),
    ).toBeNull();

    // Processing failure rolls back the event claim too
    const rollbackEventId = makeEventId('rollback');
    await expect(
      handleRazorpayWebhook({
        rawBody,
        signatureHeader: signWebhook(rawBody),
        eventIdHeader: rollbackEventId,
        webhookSecret: MOCK_WEBHOOK_SECRET,
        client: createMockClient({
          fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
            makePayment({ id: payId, order_id: attempt.providerOrderId }),
          ),
        }),
        processor: async () => {
          throw new Error('simulated transient DB failure');
        },
      }),
    ).rejects.toThrow('simulated transient DB failure');

    expect(
      await prisma.paymentWebhookEvent.findUnique({ where: { providerEventId: rollbackEventId } }),
    ).toBeNull();
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe(
      'PENDING_HOLD',
    );
  });

  it('records unsupported refunded status and unknown local order as REQUIRES_RECONCILIATION with 200', async () => {
    // 1. Unknown local order
    const unknownEventId = makeEventId('unknown-order');
    const unknownRaw = buildPaymentWebhookRaw({
      event: 'payment.captured',
      paymentId: `pay_${runId}_unk`,
      orderId: `order_${runId}_does_not_exist`,
    });
    const unkRes = await handleRazorpayWebhook({
      rawBody: unknownRaw,
      signatureHeader: signWebhook(unknownRaw),
      eventIdHeader: unknownEventId,
      webhookSecret: MOCK_WEBHOOK_SECRET,
      client: createMockClient(),
    });
    expect(unkRes.status).toBe(200);
    expect(unkRes.body.outcome).toBe('REQUIRES_RECONCILIATION');

    const unkRow = await prisma.paymentWebhookEvent.findUniqueOrThrow({
      where: { providerEventId: unknownEventId },
    });
    expect(unkRow.status).toBe('REQUIRES_RECONCILIATION');
    expect(unkRow.processingError).toContain('UNKNOWN_LOCAL_ORDER');

    // 2. Unsupported provider status: 'refunded'
    const { booking, attempt } = await createHoldAndOrder([seatIds[5]]);
    const refundedEventId = makeEventId('refunded');
    const refundedPayId = `pay_${runId}_refunded`;
    const refundedRaw = buildPaymentWebhookRaw({
      event: 'payment.captured',
      paymentId: refundedPayId,
      orderId: attempt.providerOrderId,
    });
    const refundedRes = await handleRazorpayWebhook({
      rawBody: refundedRaw,
      signatureHeader: signWebhook(refundedRaw),
      eventIdHeader: refundedEventId,
      webhookSecret: MOCK_WEBHOOK_SECRET,
      client: createMockClient({
        fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
          makePayment({
            id: refundedPayId,
            order_id: attempt.providerOrderId,
            status: 'refunded',
            captured: false,
          }),
        ),
      }),
    });
    expect(refundedRes.status).toBe(200);
    expect(refundedRes.body.outcome).toBe('REQUIRES_RECONCILIATION');
    expect(refundedRes.body.reason).toBe('UNSUPPORTED_PAYMENT_STATUS');

    const refundedRow = await prisma.paymentWebhookEvent.findUniqueOrThrow({
      where: { providerEventId: refundedEventId },
    });
    expect(refundedRow.status).toBe('REQUIRES_RECONCILIATION');
    expect(refundedRow.processingError).toContain('UNSUPPORTED_PAYMENT_STATUS');
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe(
      'PENDING_HOLD',
    );
  });
});
