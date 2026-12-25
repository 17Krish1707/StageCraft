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
  RazorpayNetworkError,
  type RazorpayClient,
  type RazorpayOrder,
  type RazorpayPayment,
  type RazorpayRefund,
} from '../modules/payments/razorpay.client.js';
import {
  computeExponentialBackoffMs,
  runRefundRecoveryBatch,
  startRefundRecoveryWorker,
} from '../modules/payments/refund-worker.service.js';

const app = createApp({
  rateLimitPolicies: {
    authIp: { limit: 1000, windowMs: 60_000 },
    holdIp: { limit: 1000, windowMs: 60_000 },
    holdUser: { limit: 1000, windowMs: 60_000 },
  },
});
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const MOCK_KEY_ID = 'rzp_test_mockWorkerKey';

let organizerId = '';
let customerAId = '';
let customerAToken = '';
let venueId = '';
let showtimeId = '';
let seatIds: string[] = [];

function makeKey(label: string): string {
  return `m3-rw-${label}-${runId}-${crypto.randomUUID()}`;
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
      reason: 'WORKER_TEST_REFUND',
      idempotencyKey: makeKey('refund'),
    }),
  );
}

beforeAll(async () => {
  const organizer = await prisma.user.create({
    data: {
      name: 'Worker Organizer',
      email: `m3-rw-org-${runId}@stagecraft.local`,
      passwordHash: await hashPassword('WorkerOrg!123'),
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const regA = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Customer Worker A',
      email: `m3-rw-a-${runId}@stagecraft.local`,
      password: 'CustWorkerAlpha!123',
    });
  customerAId = regA.body.user.id as string;
  customerAToken = regA.body.accessToken as string;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Worker Hall ${runId}`,
      city: 'Bengaluru',
      address: 'Indiranagar, Bengaluru',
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
      slug: `worker-event-${runId}`,
      title: 'Worker Symphony',
      category: 'Classical & Jazz',
      description: 'Tests refund recovery worker polling, locking, backoff, and shutdown.',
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
    where: { email: { startsWith: 'm3-rw-' } },
  });
  await disconnectPrisma();
});

describe('M3 Real Payments Step 2F — Refund Recovery Worker', () => {
  it('computes bounded exponential backoff', () => {
    expect(computeExponentialBackoffMs(1, 1000, 10_000)).toBe(1000);
    expect(computeExponentialBackoffMs(2, 1000, 10_000)).toBe(2000);
    expect(computeExponentialBackoffMs(3, 1000, 10_000)).toBe(4000);
    expect(computeExponentialBackoffMs(10, 1000, 10_000)).toBe(10_000);
  });

  it('picks up and processes a PENDING refund while keeping PaymentTransaction CAPTURED', async () => {
    const { txRow, payId } = await createCapturedTransaction(0, 'pending-pick');
    const refund = await createPendingRefund(txRow.id, 200000);

    const createRefund = vi.fn<RazorpayClient['createRefund']>().mockResolvedValue(
      makeRemoteRefund({
        id: `rfnd_${runId}_pick`,
        payment_id: payId,
        amount: 200000,
        receipt: refund.id,
        status: 'processed',
      }),
    );

    const summary = await runRefundRecoveryBatch({
      client: createMockClient({ createRefund }),
      batchSize: 10,
    });

    expect(summary.processed).toBeGreaterThanOrEqual(1);
    const dbRefund = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(dbRefund.status).toBe('PROCESSED');
    expect(dbRefund.nextRetryAt).toBeNull();
    expect(
      (await prisma.paymentTransaction.findUniqueOrThrow({ where: { id: txRow.id } })).status,
    ).toBe('CAPTURED');
  });

  it('recovers stale PROCESSING refunds (with known ID, crash after accept, and crash before request)', async () => {
    // 1. Stale PROCESSING with known providerRefundId -> reconciled to PROCESSED
    const caseKnown = await createCapturedTransaction(1, 'stale-known');
    const refKnown = await createPendingRefund(caseKnown.txRow.id, 200000);
    const staleDate = new Date(Date.now() - 120_000);
    await prisma.$executeRaw`
      UPDATE refunds
      SET status = 'PROCESSING'::"RefundStatus",
          provider_refund_id = ${`rfnd_${runId}_known`},
          updated_at = ${staleDate}::timestamptz
      WHERE id = ${refKnown.id}::uuid
    `;

    // 2. Crash AFTER provider accepted (no local providerRefundId yet) -> 1 match -> PROCESSED
    const caseAccepted = await createCapturedTransaction(2, 'crash-after');
    const refAccepted = await createPendingRefund(caseAccepted.txRow.id, 200000);
    await prisma.$executeRaw`
      UPDATE refunds
      SET status = 'PROCESSING'::"RefundStatus",
          updated_at = ${staleDate}::timestamptz
      WHERE id = ${refAccepted.id}::uuid
    `;

    // 3. Crash BEFORE provider request (0 matches) -> moves to UNCERTAIN with backoff (no immediate createRefund)
    const caseBefore = await createCapturedTransaction(3, 'crash-before');
    const refBefore = await createPendingRefund(caseBefore.txRow.id, 200000);
    await prisma.$executeRaw`
      UPDATE refunds
      SET status = 'PROCESSING'::"RefundStatus",
          updated_at = ${staleDate}::timestamptz
      WHERE id = ${refBefore.id}::uuid
    `;

    const createRefund = vi.fn<RazorpayClient['createRefund']>();
    const fetchRefundsForPayment = vi
      .fn<RazorpayClient['fetchRefundsForPayment']>()
      .mockImplementation(async (paymentId) => {
        if (paymentId === caseKnown.payId) {
          return [
            makeRemoteRefund({
              id: `rfnd_${runId}_known`,
              payment_id: caseKnown.payId,
              amount: 200000,
              status: 'processed',
            }),
          ];
        }
        if (paymentId === caseAccepted.payId) {
          return [
            makeRemoteRefund({
              id: `rfnd_${runId}_accepted`,
              payment_id: caseAccepted.payId,
              amount: 200000,
              notes: { stagecraftRefundId: refAccepted.id },
              status: 'processed',
            }),
          ];
        }
        return [];
      });

    await runRefundRecoveryBatch({
      client: createMockClient({ createRefund, fetchRefundsForPayment }),
      staleProcessingMs: 60_000,
      baseBackoffMs: 10_000,
      batchSize: 10,
    });

    expect((await prisma.refund.findUniqueOrThrow({ where: { id: refKnown.id } })).status).toBe(
      'PROCESSED',
    );
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: refAccepted.id } })).status).toBe(
      'PROCESSED',
    );
    const beforeAfter = await prisma.refund.findUniqueOrThrow({ where: { id: refBefore.id } });
    expect(beforeAfter.status).toBe('UNCERTAIN');
    expect(beforeAfter.nextRetryAt).toBeInstanceOf(Date);
    expect(createRefund).not.toHaveBeenCalled();
  });

  it('retries UNCERTAIN with exact same idempotencyKey after backoff, and keeps ambiguous multi-match UNCERTAIN', async () => {
    // 1. Zero matches + backoff elapsed -> retries with EXACT SAME idempotencyKey
    const retryCase = await createCapturedTransaction(4, 'unc-retry');
    const retryRefund = await createPendingRefund(retryCase.txRow.id, 200000);
    await prisma.refund.update({
      where: { id: retryRefund.id },
      data: { status: 'UNCERTAIN', nextRetryAt: new Date(Date.now() - 5_000) },
    });

    const createRefund = vi.fn<RazorpayClient['createRefund']>().mockResolvedValue(
      makeRemoteRefund({
        id: `rfnd_${runId}_retried`,
        payment_id: retryCase.payId,
        amount: 200000,
        receipt: retryRefund.id,
        status: 'processed',
      }),
    );

    await runRefundRecoveryBatch({
      client: createMockClient({
        createRefund,
        fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockResolvedValue([]),
      }),
      batchSize: 10,
    });

    expect(createRefund).toHaveBeenCalledTimes(1);
    expect(createRefund).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: retryCase.payId,
        receipt: retryRefund.id,
        idempotencyKey: retryRefund.id,
      }),
    );
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: retryRefund.id } })).status).toBe(
      'PROCESSED',
    );

    // 2. Multiple matches -> keeps UNCERTAIN and does NOT call createRefund
    const multiCase = await createCapturedTransaction(5, 'unc-multi');
    const multiRefund = await createPendingRefund(multiCase.txRow.id, 200000);
    await prisma.refund.update({
      where: { id: multiRefund.id },
      data: { status: 'UNCERTAIN', nextRetryAt: new Date(Date.now() - 5_000) },
    });

    const multiCreate = vi.fn<RazorpayClient['createRefund']>();
    await runRefundRecoveryBatch({
      client: createMockClient({
        createRefund: multiCreate,
        fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockResolvedValue([
          makeRemoteRefund({
            id: `rfnd_${runId}_mm1`,
            payment_id: multiCase.payId,
            amount: 200000,
            receipt: multiRefund.id,
          }),
          makeRemoteRefund({
            id: `rfnd_${runId}_mm2`,
            payment_id: multiCase.payId,
            amount: 200000,
            receipt: multiRefund.id,
          }),
        ]),
      }),
      batchSize: 10,
    });

    expect(multiCreate).not.toHaveBeenCalled();
    const dbMulti = await prisma.refund.findUniqueOrThrow({ where: { id: multiRefund.id } });
    expect(dbMulti.status).toBe('UNCERTAIN');
    expect(dbMulti.failureMessage).toContain('MULTIPLE_MATCHING_REFUNDS');
  });

  it('prevents duplicate provider requests when two workers process the same refund concurrently', async () => {
    const concCase = await createCapturedTransaction(6, 'two-workers');
    const refund = await createPendingRefund(concCase.txRow.id, 200000);

    let releaseRemote!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseRemote = resolve;
    });

    const createRefund = vi.fn<RazorpayClient['createRefund']>().mockImplementation(async () => {
      await gate;
      return makeRemoteRefund({
        id: `rfnd_${runId}_two_workers`,
        payment_id: concCase.payId,
        amount: 200000,
        receipt: refund.id,
        status: 'processed',
      });
    });
    const client = createMockClient({ createRefund });

    const w1 = runRefundRecoveryBatch({ client, batchSize: 10 });
    await new Promise((r) => setTimeout(r, 60));
    const w2 = runRefundRecoveryBatch({ client, batchSize: 10 });

    await new Promise((r) => setTimeout(r, 60));
    releaseRemote();

    await Promise.all([w1, w2]);
    expect(createRefund).toHaveBeenCalledTimes(1);
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
      'PROCESSED',
    );
  });

  it('supports graceful worker shutdown and restart, and keeps backoff on retry timeout', async () => {
    const shutdownCase = await createCapturedTransaction(7, 'shutdown');
    const refund = await createPendingRefund(shutdownCase.txRow.id, 200000);

    let finishBatch!: () => void;
    const batchGate = new Promise<void>((resolve) => {
      finishBatch = resolve;
    });

    const timeoutClient = createMockClient({
      createRefund: vi.fn<RazorpayClient['createRefund']>().mockImplementation(async () => {
        await batchGate;
        throw new RazorpayNetworkError('TIMEOUT', 'simulated timeout');
      }),
    });

    const worker1 = startRefundRecoveryWorker({
      client: timeoutClient,
      pollIntervalMs: 50,
      baseBackoffMs: 60_000,
      batchSize: 5,
    });

    await new Promise((r) => setTimeout(r, 60));
    const stopPromise = worker1.stop();
    finishBatch();
    await stopPromise;
    expect(worker1.isRunning()).toBe(false);

    const afterTimeout = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(afterTimeout.status).toBe('UNCERTAIN');
    expect(afterTimeout.nextRetryAt).toBeInstanceOf(Date);

    // Restart worker after backoff expires -> recovers cleanly
    await prisma.refund.update({
      where: { id: refund.id },
      data: { nextRetryAt: new Date(Date.now() - 1000) },
    });

    const recoverClient = createMockClient({
      fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockResolvedValue([
        makeRemoteRefund({
          id: `rfnd_${runId}_restart`,
          payment_id: shutdownCase.payId,
          amount: 200000,
          receipt: refund.id,
          status: 'processed',
        }),
      ]),
    });

    let completed = false;
    const worker2 = startRefundRecoveryWorker({
      client: recoverClient,
      pollIntervalMs: 50,
      batchSize: 5,
      onBatch() {
        completed = true;
      },
    });
    await new Promise((r) => setTimeout(r, 150));
    await worker2.stop();

    expect(completed).toBe(true);
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
      'PROCESSED',
    );
  });

  it('prevents stale pending reconciliation from overwriting a newer PROCESSED state', async () => {
    const { txRow, payId } = await createCapturedTransaction(8, 'stale-pending-overwrite');
    const refund = await createPendingRefund(txRow.id, 200000);
    await prisma.refund.update({
      where: { id: refund.id },
      data: { status: 'PROCESSING', providerRefundId: `rfnd_${runId}_sp` },
    });

    let releaseStaleFetch!: () => void;
    const staleGate = new Promise<void>((resolve) => {
      releaseStaleFetch = resolve;
    });
    let staleStarted!: () => void;
    const staleStartedPromise = new Promise<void>((resolve) => {
      staleStarted = resolve;
    });

    const staleClient = createMockClient({
      fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockImplementation(
        async () => {
          staleStarted();
          await staleGate;
          return [
            makeRemoteRefund({
              id: `rfnd_${runId}_sp`,
              payment_id: payId,
              amount: 200000,
              status: 'pending',
            }),
          ];
        },
      ),
    });

    const { reconcileRefund } = await import('../modules/payments/refunds.service.js');
    const stalePromise = reconcileRefund({ refundId: refund.id, client: staleClient });
    await staleStartedPromise;

    // A newer worker/call marks the refund PROCESSED while stale fetch is still in flight.
    const freshClient = createMockClient({
      fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockResolvedValue([
        makeRemoteRefund({
          id: `rfnd_${runId}_sp`,
          payment_id: payId,
          amount: 200000,
          status: 'processed',
        }),
      ]),
    });
    const freshRes = await reconcileRefund({ refundId: refund.id, client: freshClient });
    expect(freshRes.body.outcome).toBe('PROCESSED');

    // Now release the stale `pending` response -> must NOT regress PROCESSED back to PROCESSING.
    releaseStaleFetch();
    const staleRes = await stalePromise;
    expect(staleRes.status).toBe(200);
    expect(staleRes.body.staleSkipped).toBe(true);

    const dbRefund = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(dbRefund.status).toBe('PROCESSED');
    expect(dbRefund.processedAt).toBeInstanceOf(Date);
  });

  it('prevents stale zero-match reconciliation from overwriting a newer PROCESSING claim', async () => {
    const { txRow } = await createCapturedTransaction(9, 'stale-zero-overwrite');
    const refund = await createPendingRefund(txRow.id, 200000);
    await prisma.refund.update({
      where: { id: refund.id },
      data: { status: 'UNCERTAIN', nextRetryAt: new Date(Date.now() - 5_000) },
    });

    let releaseStaleFetch!: () => void;
    const staleGate = new Promise<void>((resolve) => {
      releaseStaleFetch = resolve;
    });
    let staleStarted!: () => void;
    const staleStartedPromise = new Promise<void>((resolve) => {
      staleStarted = resolve;
    });

    const staleClient = createMockClient({
      fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockImplementation(
        async () => {
          staleStarted();
          await staleGate;
          return [];
        },
      ),
    });

    const { reconcileRefund } = await import('../modules/payments/refunds.service.js');
    const stalePromise = reconcileRefund({ refundId: refund.id, client: staleClient });
    await staleStartedPromise;

    // A newer worker claims UNCERTAIN -> PROCESSING (bumps updated_at and clears next_retry_at).
    await prisma.$executeRaw`
      UPDATE refunds
      SET status = 'PROCESSING'::"RefundStatus",
          attempt_count = attempt_count + 1,
          next_retry_at = NULL,
          updated_at = clock_timestamp()
      WHERE id = ${refund.id}::uuid
    `;

    releaseStaleFetch();
    const staleRes = await stalePromise;
    expect(staleRes.status).toBe(409);
    expect(staleRes.body.error).toBe('REFUND_STATE_CHANGED');

    // The newer PROCESSING claim must remain completely intact!
    const dbRefund = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(dbRefund.status).toBe('PROCESSING');
    expect(dbRefund.attemptCount).toBe(1);
  });

  it('prevents two workers reconciling the same elapsed UNCERTAIN refund from issuing duplicate createRefund calls', async () => {
    const { txRow, payId } = await createCapturedTransaction(10, 'two-uncertain-workers');
    const refund = await createPendingRefund(txRow.id, 200000);
    await prisma.refund.update({
      where: { id: refund.id },
      data: { status: 'UNCERTAIN', nextRetryAt: new Date(Date.now() - 5_000) },
    });

    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let worker2FetchRelease!: () => void;
    const worker2FetchGate = new Promise<void>((resolve) => {
      worker2FetchRelease = resolve;
    });
    let fetchCalls = 0;

    const createRefund = vi.fn<RazorpayClient['createRefund']>().mockImplementation(async () => {
      await createGate;
      return makeRemoteRefund({
        id: `rfnd_${runId}_unc_once`,
        payment_id: payId,
        amount: 200000,
        receipt: refund.id,
        status: 'processed',
      });
    });

    const client = createMockClient({
      createRefund,
      fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockImplementation(
        async () => {
          fetchCalls += 1;
          if (fetchCalls === 2) {
            await worker2FetchGate;
          }
          return [];
        },
      ),
    });

    const w1 = runRefundRecoveryBatch({ client, batchSize: 10 });
    const w2 = runRefundRecoveryBatch({ client, batchSize: 10 });

    // Let w1 finish its 0-match fetch and claim UNCERTAIN -> PROCESSING before w2 finishes its fetch.
    await new Promise((r) => setTimeout(r, 80));
    worker2FetchRelease();
    await new Promise((r) => setTimeout(r, 60));
    releaseCreate();

    await Promise.all([w1, w2]);

    expect(createRefund).toHaveBeenCalledTimes(1);
    expect(createRefund).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: refund.id,
        receipt: refund.id,
      }),
    );
    expect((await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
      'PROCESSED',
    );
  });

  it('prevents stale PROCESSING reconciliation from overwriting a newer status', async () => {
    const { txRow, payId } = await createCapturedTransaction(11, 'stale-proc-race');
    const refund = await createPendingRefund(txRow.id, 200000);
    const staleDate = new Date(Date.now() - 120_000);
    await prisma.$executeRaw`
      UPDATE refunds
      SET status = 'PROCESSING'::"RefundStatus",
          updated_at = ${staleDate}::timestamptz
      WHERE id = ${refund.id}::uuid
    `;

    let releaseStale!: () => void;
    const staleGate = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    let staleStarted!: () => void;
    const staleStartedPromise = new Promise<void>((resolve) => {
      staleStarted = resolve;
    });

    const staleClient = createMockClient({
      fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockImplementation(
        async () => {
          staleStarted();
          await staleGate;
          return [];
        },
      ),
    });

    const staleBatch = runRefundRecoveryBatch({
      client: staleClient,
      staleProcessingMs: 60_000,
      batchSize: 10,
    });
    await staleStartedPromise;

    // Newer reconciliation finds the accepted refund and marks it PROCESSED.
    const freshClient = createMockClient({
      fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockResolvedValue([
        makeRemoteRefund({
          id: `rfnd_${runId}_proc_fresh`,
          payment_id: payId,
          amount: 200000,
          receipt: refund.id,
          status: 'processed',
        }),
      ]),
    });
    const freshSummary = await runRefundRecoveryBatch({
      client: freshClient,
      staleProcessingMs: 60_000,
      batchSize: 10,
    });
    expect(freshSummary.processed).toBe(1);

    // Release stale 0-match batch -> must skip without overwriting PROCESSED.
    releaseStale();
    const staleSummary = await staleBatch;
    expect(staleSummary.skipped).toBe(1);

    const dbRefund = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(dbRefund.status).toBe('PROCESSED');
    expect(dbRefund.providerRefundId).toBe(`rfnd_${runId}_proc_fresh`);
  });
});
