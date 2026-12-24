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
import {
  createRazorpayClient,
  RazorpayNetworkError,
  RazorpayProviderError,
  type RazorpayClient,
  type RazorpayOrder,
  type RazorpayPayment,
  type RazorpayRefund,
} from '../modules/payments/razorpay.client.js';
import { executeRefund, reconcileRefund } from '../modules/payments/refunds.service.js';

const app = createApp();
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const MOCK_KEY_ID = 'rzp_test_mockRefundKey';

let organizerId = '';
let customerAId = '';
let customerAToken = '';
let venueId = '';
let showtimeId = '';
let seatIds: string[] = [];

function makeKey(label: string): string {
  return `m3-rf-${label}-${runId}-${crypto.randomUUID()}`;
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
    status: 'processed',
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

async function createCapturedTransaction(seatIndex: number, paymentLabel: string) {
  const holdRes = await request(app)
    .post(`/api/shows/${showtimeId}/holds`)
    .set('Authorization', `Bearer ${customerAToken}`)
    .set('Idempotency-Key', makeKey(`hold-${paymentLabel}`))
    .send({ seatIds: [seatIds[seatIndex]] });
  expect(holdRes.status).toBe(201);
  const booking = holdRes.body.booking as { id: string };

  const orderRes = await createOrReconcilePaymentOrder({
    userId: customerAId,
    bookingId: booking.id,
    idempotencyKey: makeKey(`order-${paymentLabel}`),
    client: createMockClient(),
    keyId: MOCK_KEY_ID,
  });
  expect(orderRes.status).toBe(201);
  const attempt = (
    orderRes.body as { paymentAttempt: { id: string; providerOrderId: string } }
  ).paymentAttempt;

  const payId = `pay_${runId}_${paymentLabel}`;
  const procRes = await processVerifiedProviderPayment({
    bookingId: booking.id,
    paymentAttemptId: attempt.id,
    expectedOrderId: attempt.providerOrderId,
    providerPayment: makePayment(payId, attempt.providerOrderId, 200000),
  });
  expect(procRes.body.outcome).toBe('CONFIRMED');

  const txRow = await prisma.paymentTransaction.findUniqueOrThrow({
    where: { providerPaymentId: payId },
  });

  return { booking, attempt, txRow, payId };
}

async function createPendingRefund(txId: string, amountMinor = 200000, reason = 'TEST_REFUND') {
  return prisma.$transaction((tx) =>
    createRefundRecordForTransaction(tx, {
      paymentTransactionId: txId,
      amountMinor,
      currencyCode: 'INR',
      reason,
      idempotencyKey: makeKey('refund-row'),
    }),
  );
}

beforeAll(async () => {
  const organizer = await prisma.user.create({
    data: {
      name: 'Refund Organizer',
      email: `m3-rf-org-${runId}@stagecraft.local`,
      passwordHash: await hashPassword('RefundOrg!123'),
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const regA = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Customer Refund A',
      email: `m3-rf-a-${runId}@stagecraft.local`,
      password: 'CustRefundAlpha!123',
    });
  customerAId = regA.body.user.id as string;
  customerAToken = regA.body.accessToken as string;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Refund Hall ${runId}`,
      city: 'Bengaluru',
      address: 'Lavelle Road, Bengaluru',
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
      slug: `refund-event-${runId}`,
      title: 'Refund Symphony',
      category: 'Classical & Jazz',
      description: 'Tests Razorpay refund execution, idempotency, and reconciliation.',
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
    where: { email: { startsWith: 'm3-rf-' } },
  });
  await disconnectPrisma();
});

describe('M3 Real Payments Step 2E — Razorpay Refund Execution & Reconciliation', () => {
  it('Razorpay client sends documented X-Refund-Idempotency header and validates refund responses', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify(
          makeRemoteRefund({
            id: 'rfnd_client_test',
            payment_id: 'pay_client_test',
            amount: 50000,
            receipt: 'local-refund-uuid-1234',
            status: 'pending',
          }),
        ),
        { status: 200 },
      ),
    );

    const client = createRazorpayClient({
      keyId: MOCK_KEY_ID,
      keySecret: 'mock_secret',
      fetchImpl: fetchMock,
    });

    const result = await client.createRefund({
      paymentId: 'pay_client_test',
      amountMinor: 50000,
      receipt: 'local-refund-uuid-1234',
      idempotencyKey: 'local-refund-uuid-1234',
      notes: { stagecraftRefundId: 'local-refund-uuid-1234' },
    });

    expect(result.status).toBe('pending');
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.razorpay.com/v1/payments/pay_client_test/refund',
    );
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>)['X-Refund-Idempotency']).toBe(
      'local-refund-uuid-1234',
    );
  });

  it('executes successful refund (PROCESSED), keeps PaymentTransaction CAPTURED, and replays safely', async () => {
    const { txRow, payId } = await createCapturedTransaction(0, 'ok');
    const refund = await createPendingRefund(txRow.id, 200000);

    const createRefund = vi.fn<RazorpayClient['createRefund']>().mockResolvedValue(
      makeRemoteRefund({
        id: `rfnd_${runId}_ok`,
        payment_id: payId,
        amount: 200000,
        receipt: refund.id,
        status: 'processed',
      }),
    );
    const client = createMockClient({ createRefund });

    const res = await executeRefund({ refundId: refund.id, client });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('PROCESSED');
    expect(createRefund).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: payId,
        amountMinor: 200000,
        receipt: refund.id,
        idempotencyKey: refund.id,
      }),
    );

    const dbRefund = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(dbRefund.status).toBe('PROCESSED');
    expect(dbRefund.providerRefundId).toBe(`rfnd_${runId}_ok`);
    expect(dbRefund.processedAt).toBeInstanceOf(Date);

    // Captured transaction MUST remain CAPTURED
    const dbTx = await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: txRow.id } });
    expect(dbTx.status).toBe('CAPTURED');

    // Duplicate execution request is a safe no-op
    const replay = await executeRefund({ refundId: refund.id, client });
    expect(replay.status).toBe(200);
    expect(replay.body.outcome).toBe('ALREADY_PROCESSED');
    expect(createRefund).toHaveBeenCalledTimes(1);
  });

  it('keeps provider-pending refund as PROCESSING and completes it via reconcileRefund', async () => {
    const { txRow, payId } = await createCapturedTransaction(1, 'pending');
    const refund = await createPendingRefund(txRow.id, 200000);

    const client = createMockClient({
      createRefund: vi.fn<RazorpayClient['createRefund']>().mockResolvedValue(
        makeRemoteRefund({
          id: `rfnd_${runId}_pend`,
          payment_id: payId,
          amount: 200000,
          receipt: refund.id,
          status: 'pending',
        }),
      ),
      fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockResolvedValue([
        makeRemoteRefund({
          id: `rfnd_${runId}_pend`,
          payment_id: payId,
          amount: 200000,
          receipt: refund.id,
          status: 'processed',
        }),
      ]),
    });

    const execRes = await executeRefund({ refundId: refund.id, client });
    expect(execRes.status).toBe(200);
    expect(execRes.body.outcome).toBe('PROCESSING');

    const dbPending = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(dbPending.status).toBe('PROCESSING');
    expect(dbPending.processedAt).toBeNull();

    // Re-executing while PROCESSING must NOT call createRefund again
    const dupRes = await executeRefund({ refundId: refund.id, client });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error).toBe('REFUND_IN_PROGRESS');

    // Reconcile transitions PROCESSING -> PROCESSED
    const recRes = await reconcileRefund({ refundId: refund.id, client });
    expect(recRes.status).toBe(200);
    expect(recRes.body.outcome).toBe('PROCESSED');
    const dbDone = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(dbDone.status).toBe('PROCESSED');
    expect(dbDone.processedAt).toBeInstanceOf(Date);
  });

  it('marks definitive 4xx provider rejection as FAILED without leaking secrets', async () => {
    const { txRow } = await createCapturedTransaction(2, 'rejected');
    const refund = await createPendingRefund(txRow.id, 200000);

    const client = createMockClient({
      createRefund: vi.fn<RazorpayClient['createRefund']>().mockRejectedValue(
        new RazorpayProviderError({
          statusCode: 400,
          providerCode: 'BAD_REQUEST_ERROR',
          providerDescription: 'Insufficient balance for refund',
        }),
      ),
    });

    const res = await executeRefund({ refundId: refund.id, client });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('REFUND_REJECTED');

    const dbRefund = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(dbRefund.status).toBe('FAILED');
    expect(dbRefund.failureMessage).toBe('Insufficient balance for refund');
  });

  it('marks timeout UNCERTAIN, blocks blind retries, and recovers 1 match / leaves 0 or >1 UNCERTAIN', async () => {
    // 1. Timeout + 1 matching refund (crash/timeout recovery via notes.stagecraftRefundId)
    const { txRow, payId } = await createCapturedTransaction(3, 'timeout-one');
    const refund = await createPendingRefund(txRow.id, 200000);
    const createRefund = vi
      .fn<RazorpayClient['createRefund']>()
      .mockRejectedValue(new RazorpayNetworkError('TIMEOUT', 'request timed out'));

    const clientOne = createMockClient({
      createRefund,
      fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockResolvedValue([
        makeRemoteRefund({
          id: `rfnd_${runId}_recovered`,
          payment_id: payId,
          amount: 200000,
          notes: { stagecraftRefundId: refund.id },
          status: 'processed',
        }),
      ]),
    });

    const timeoutRes = await executeRefund({ refundId: refund.id, client: clientOne });
    expect(timeoutRes.status).toBe(503);
    expect(timeoutRes.body.error).toBe('REFUND_OUTCOME_UNCERTAIN');

    // Blind retry is blocked
    const blindRetry = await executeRefund({ refundId: refund.id, client: clientOne });
    expect(blindRetry.status).toBe(409);
    expect(blindRetry.body.error).toBe('REFUND_REQUIRES_RECONCILIATION');
    expect(createRefund).toHaveBeenCalledTimes(1);

    // Reconciliation recovers the accepted refund
    const recovered = await reconcileRefund({ refundId: refund.id, client: clientOne });
    expect(recovered.status).toBe(200);
    expect(recovered.body.outcome).toBe('PROCESSED');

    // 2. Reconciliation finds 0 matches -> stays UNCERTAIN
    const zeroCase = await createCapturedTransaction(4, 'rec-zero');
    const zeroRefund = await createPendingRefund(zeroCase.txRow.id, 200000);
    await prisma.refund.update({ where: { id: zeroRefund.id }, data: { status: 'UNCERTAIN' } });
    const zeroRes = await reconcileRefund({
      refundId: zeroRefund.id,
      client: createMockClient({
        fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockResolvedValue([]),
      }),
    });
    expect(zeroRes.status).toBe(503);
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: zeroRefund.id } })).status).toBe(
      'UNCERTAIN',
    );

    // 3. Reconciliation finds multiple matches -> stays UNCERTAIN with 409
    const multiCase = await createCapturedTransaction(5, 'rec-multi');
    const multiRefund = await createPendingRefund(multiCase.txRow.id, 200000);
    await prisma.refund.update({ where: { id: multiRefund.id }, data: { status: 'UNCERTAIN' } });
    const multiRes = await reconcileRefund({
      refundId: multiRefund.id,
      client: createMockClient({
        fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockResolvedValue([
          makeRemoteRefund({
            id: `rfnd_${runId}_m1`,
            payment_id: multiCase.payId,
            amount: 200000,
            receipt: multiRefund.id,
          }),
          makeRemoteRefund({
            id: `rfnd_${runId}_m2`,
            payment_id: multiCase.payId,
            amount: 200000,
            receipt: multiRefund.id,
          }),
        ]),
      }),
    });
    expect(multiRes.status).toBe(409);
    expect(multiRes.body.error).toBe('REFUND_RECONCILIATION_AMBIGUOUS');
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: multiRefund.id } })).status).toBe(
      'UNCERTAIN',
    );
  });

  it('prevents concurrent execution of the same refund and prevents concurrent refunds from exceeding captured amount', async () => {
    // 1. Concurrent execution of the SAME refund
    const { txRow, payId } = await createCapturedTransaction(6, 'conc-same');
    const refund = await createPendingRefund(txRow.id, 200000);

    let releaseRemote!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRemote = resolve;
    });
    const createRefund = vi.fn<RazorpayClient['createRefund']>().mockImplementation(async () => {
      await gate;
      return makeRemoteRefund({
        id: `rfnd_${runId}_conc`,
        payment_id: payId,
        amount: 200000,
        receipt: refund.id,
        status: 'processed',
      });
    });
    const client = createMockClient({ createRefund });

    const req1 = executeRefund({ refundId: refund.id, client });
    await new Promise((r) => setTimeout(r, 60));
    const req2 = await executeRefund({ refundId: refund.id, client });

    expect(req2.status).toBe(409);
    expect(req2.body.error).toBe('REFUND_IN_PROGRESS');

    releaseRemote();
    const res1 = await req1;
    expect(res1.status).toBe(200);
    expect(createRefund).toHaveBeenCalledTimes(1);

    // 2. Two refunds competing for the remaining refundable amount (captured = 200000)
    const compCase = await createCapturedTransaction(7, 'compete');
    const [r1, r2] = await Promise.allSettled([
      createPendingRefund(compCase.txRow.id, 150000, 'COMPETE_1'),
      createPendingRefund(compCase.txRow.id, 150000, 'COMPETE_2'),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const reservedSum = await prisma.refund.aggregate({
      where: { paymentTransactionId: compCase.txRow.id, status: { not: 'FAILED' } },
      _sum: { amountMinor: true },
    });
    expect(reservedSum._sum.amountMinor).toBe(150000);
  });
});
