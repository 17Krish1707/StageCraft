import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';
import { createOrReconcilePaymentOrder } from '../modules/payments/payment-orders.service.js';
import {
  RazorpayNetworkError,
  RazorpayProviderError,
  type RazorpayClient,
  type RazorpayOrder,
} from '../modules/payments/razorpay.client.js';

const app = createApp({
  rateLimitPolicies: {
    authIp: { limit: 1000, windowMs: 60_000 },
    holdIp: { limit: 1000, windowMs: 60_000 },
    holdUser: { limit: 1000, windowMs: 60_000 },
  },
});
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const MOCK_KEY_ID = 'rzp_test_mockOrderKey';

let organizerId = '';
let organizerToken = '';
let customerAId = '';
let customerAToken = '';
let customerBId = '';
let customerBToken = '';
let venueId = '';
let showtimeId = '';
let closedShowtimeId = '';
let seatIds: string[] = [];

function makeKey(label: string): string {
  return `m3-po-${label}-${runId}-${crypto.randomUUID()}`;
}

function makeOrder(overrides: Partial<RazorpayOrder> & { id: string; receipt: string }): RazorpayOrder {
  return {
    entity: 'order',
    amount: 200000,
    amount_paid: 0,
    amount_due: 200000,
    currency: 'INR',
    status: 'created',
    created_at: Math.floor(Date.now() / 1000),
    ...overrides,
  };
}

function createMockClient(overrides?: Partial<RazorpayClient>): RazorpayClient {
  return {
    createOrder: vi.fn<RazorpayClient['createOrder']>(),
    fetchPayment: vi.fn<RazorpayClient['fetchPayment']>(),
    fetchOrdersByReceipt: vi.fn<RazorpayClient['fetchOrdersByReceipt']>().mockResolvedValue([]),
    createRefund: vi.fn<RazorpayClient['createRefund']>(),
    fetchRefundsForPayment: vi.fn<RazorpayClient['fetchRefundsForPayment']>().mockResolvedValue([]),
    ...overrides,
  };
}

async function createHold(token: string, targetSeatIds: string[]) {
  const res = await request(app)
    .post(`/api/shows/${showtimeId}/holds`)
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', makeKey('hold'))
    .send({ seatIds: targetSeatIds });
  expect(res.status).toBe(201);
  return res.body.booking as { id: string; totalMinor: number; currencyCode: string };
}

beforeAll(async () => {
  const orgPassword = 'PayOrderOrg!123';
  const orgHash = await hashPassword(orgPassword);
  const organizer = await prisma.user.create({
    data: {
      name: 'PayOrder Organizer',
      email: `m3-po-org-${runId}@stagecraft.local`,
      passwordHash: orgHash,
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const orgLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: organizer.email, password: orgPassword });
  organizerToken = orgLogin.body.accessToken as string;

  const regA = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Customer Order A',
      email: `m3-po-a-${runId}@stagecraft.local`,
      password: 'CustOrderAlpha!123',
    });
  customerAId = regA.body.user.id as string;
  customerAToken = regA.body.accessToken as string;

  const regB = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Customer Order B',
      email: `m3-po-b-${runId}@stagecraft.local`,
      password: 'CustOrderBeta!123',
    });
  customerBId = regB.body.user.id as string;
  customerBToken = regB.body.accessToken as string;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `PayOrder Hall ${runId}`,
      city: 'Bengaluru',
      address: '100 Feet Road, Indiranagar',
    },
  });
  venueId = venue.id;

  const seats = await Promise.all(
    Array.from({ length: 19 }, (_, idx) =>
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
      slug: `pay-order-event-${runId}`,
      title: 'Razorpay Order Symphony',
      category: 'Classical & Jazz',
      description: 'Tests Razorpay order creation, reconciliation, and concurrency.',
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

  const closedShowtime = await prisma.showtime.create({
    data: {
      eventId: event.id,
      startsAt: new Date(Date.now() + 8 * 24 * 60 * 60 * 1000),
      holdDurationSeconds: 300,
      status: 'CLOSED',
    },
  });
  closedShowtimeId = closedShowtime.id;

  await prisma.showSeat.createMany({
    data: seats.map((seat) => ({
      showtimeId,
      seatId: seat.id,
      priceMinor: 200000,
      currencyCode: 'INR',
      status: 'AVAILABLE',
    })),
  });
  await prisma.showSeat.createMany({
    data: [
      {
        showtimeId: closedShowtimeId,
        seatId: seatIds[0],
        priceMinor: 200000,
        currencyCode: 'INR',
        status: 'AVAILABLE',
      },
    ],
  });
});

afterAll(async () => {
  const showIds = [showtimeId, closedShowtimeId].filter(Boolean);
  if (showIds.length > 0) {
    await prisma.refund.deleteMany({
      where: { paymentTransaction: { paymentAttempt: { booking: { showtimeId: { in: showIds } } } } },
    });
    await prisma.paymentTransaction.deleteMany({
      where: { paymentAttempt: { booking: { showtimeId: { in: showIds } } } },
    });
    await prisma.paymentAttempt.deleteMany({
      where: { booking: { showtimeId: { in: showIds } } },
    });
    await prisma.bookingItem.deleteMany({
      where: { booking: { showtimeId: { in: showIds } } },
    });
    await prisma.showSeat.deleteMany({ where: { showtimeId: { in: showIds } } });
    await prisma.booking.deleteMany({ where: { showtimeId: { in: showIds } } });
  }
  if (venueId) {
    await prisma.event.deleteMany({ where: { venueId } });
    await prisma.venue.deleteMany({ where: { id: venueId } });
  }
  const userIds = [organizerId, customerAId, customerBId].filter(Boolean);
  if (userIds.length > 0) {
    await prisma.idempotencyKey.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  await disconnectPrisma();
});

describe('M3 Real Payments Step 2B — Razorpay Order Creation', () => {
  it('route enforces auth, role, Idempotency-Key, and rejects untrusted body fields', async () => {
    const hold = await createHold(customerAToken, [seatIds[0]]);

    expect(
      (await request(app).post(`/api/bookings/${hold.id}/payments/order`)).status,
    ).toBe(401);

    expect(
      (
        await request(app)
          .post(`/api/bookings/${hold.id}/payments/order`)
          .set('Authorization', `Bearer ${organizerToken}`)
          .set('Idempotency-Key', makeKey('org-denied'))
      ).status,
    ).toBe(403);

    expect(
      (
        await request(app)
          .post(`/api/bookings/${hold.id}/payments/order`)
          .set('Authorization', `Bearer ${customerAToken}`)
      ).status,
    ).toBe(400);

    const untrustedBodyRes = await request(app)
      .post(`/api/bookings/${hold.id}/payments/order`)
      .set('Authorization', `Bearer ${customerAToken}`)
      .set('Idempotency-Key', makeKey('untrusted-body'))
      .send({ amountMinor: 100, currencyCode: 'INR' });
    expect(untrustedBodyRes.status).toBe(400);
    expect(untrustedBodyRes.body.error).toBe('VALIDATION_ERROR');
  });

  it('creates a Razorpay order with DB-derived amount/currency and replays safely on same key', async () => {
    const hold = await createHold(customerAToken, [seatIds[1], seatIds[2]]);
    const key = makeKey('create-ok');

    const createOrder = vi.fn<RazorpayClient['createOrder']>().mockImplementation(async (input) =>
      makeOrder({
        id: `order_${runId}_ok`,
        amount: input.amountMinor,
        currency: input.currencyCode,
        receipt: input.receipt,
      }),
    );
    const client = createMockClient({ createOrder });

    const res = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: hold.id,
      idempotencyKey: key,
      client,
      keyId: MOCK_KEY_ID,
    });

    expect(res.status).toBe(201);
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(createOrder).toHaveBeenCalledWith({
      amountMinor: 400000,
      currencyCode: 'INR',
      receipt: expect.any(String),
      notes: { bookingId: hold.id },
    });

    const body = res.body as {
      paymentAttempt: { id: string; status: string; providerOrderId: string; amountMinor: number };
      checkout: { keyId: string; orderId: string; amountMinor: number; currencyCode: string };
    };
    expect(body.paymentAttempt.status).toBe('ORDER_CREATED');
    expect(body.paymentAttempt.providerOrderId).toBe(`order_${runId}_ok`);
    expect(body.paymentAttempt.amountMinor).toBe(400000);
    expect(body.checkout).toEqual({
      keyId: MOCK_KEY_ID,
      orderId: `order_${runId}_ok`,
      amountMinor: 400000,
      currencyCode: 'INR',
    });

    const dbAttempt = await prisma.paymentAttempt.findUnique({
      where: { id: body.paymentAttempt.id },
    });
    expect(dbAttempt?.status).toBe('ORDER_CREATED');
    expect(dbAttempt?.providerOrderId).toBe(`order_${runId}_ok`);

    // Replay same key -> returns 200 with existing order, zero extra provider calls
    const replay = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: hold.id,
      idempotencyKey: key,
      client,
      keyId: MOCK_KEY_ID,
    });
    expect(replay.status).toBe(200);
    expect(createOrder).toHaveBeenCalledTimes(1);
  });

  it('rejects another customer, expired hold, released hold, seat mismatch, and closed showtime without creating attempts', async () => {
    const hold = await createHold(customerAToken, [seatIds[3]]);
    const client = createMockClient();

    // Another customer
    const forbidden = await createOrReconcilePaymentOrder({
      userId: customerBId,
      bookingId: hold.id,
      idempotencyKey: makeKey('forbidden'),
      client,
      keyId: MOCK_KEY_ID,
    });
    expect(forbidden.status).toBe(403);
    expect(await prisma.paymentAttempt.count({ where: { bookingId: hold.id } })).toBe(0);

    // Released hold
    await request(app)
      .delete(`/api/bookings/${hold.id}/hold`)
      .set('Authorization', `Bearer ${customerAToken}`);
    const released = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: hold.id,
      idempotencyKey: makeKey('released'),
      client,
      keyId: MOCK_KEY_ID,
    });
    expect(released.status).toBe(409);
    expect(released.body.error).toBe('BOOKING_CANCELLED');
    expect(await prisma.paymentAttempt.count({ where: { bookingId: hold.id } })).toBe(0);

    // Expired hold & seat reclaimed by Customer B
    const staleHold = await createHold(customerAToken, [seatIds[4]]);
    const past = new Date(Date.now() - 10_000);
    await prisma.booking.update({ where: { id: staleHold.id }, data: { expiresAt: past } });
    await prisma.showSeat.update({
      where: { showtimeId_seatId: { showtimeId, seatId: seatIds[4] } },
      data: { holdExpiresAt: past },
    });
    await createHold(customerBToken, [seatIds[4]]);

    const reclaimed = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: staleHold.id,
      idempotencyKey: makeKey('reclaimed'),
      client,
      keyId: MOCK_KEY_ID,
    });
    expect(reclaimed.status).toBe(409);
    expect(reclaimed.body.error).toBe('HOLD_EXPIRED');
    expect(await prisma.paymentAttempt.count({ where: { bookingId: staleHold.id } })).toBe(0);
    expect((await prisma.booking.findUnique({ where: { id: staleHold.id } }))?.status).toBe(
      'EXPIRED',
    );

    // Invalid (closed) showtime
    const closedSeat = await prisma.showSeat.findFirstOrThrow({
      where: { showtimeId: closedShowtimeId },
    });
    const closedBooking = await prisma.booking.create({
      data: {
        userId: customerAId,
        showtimeId: closedShowtimeId,
        status: 'PENDING_HOLD',
        totalMinor: 200000,
        currencyCode: 'INR',
        expiresAt: new Date(Date.now() + 300_000),
      },
    });
    await prisma.bookingItem.create({
      data: {
        bookingId: closedBooking.id,
        showSeatId: closedSeat.id,
        priceMinor: 200000,
        currencyCode: 'INR',
      },
    });
    await prisma.showSeat.update({
      where: { id: closedSeat.id },
      data: {
        status: 'HELD',
        currentBookingId: closedBooking.id,
        holdExpiresAt: new Date(Date.now() + 300_000),
      },
    });

    const closedRes = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: closedBooking.id,
      idempotencyKey: makeKey('closed-show'),
      client,
      keyId: MOCK_KEY_ID,
    });
    expect(closedRes.status).toBe(409);
    expect(closedRes.body.error).toBe('SHOWTIME_NOT_AVAILABLE');
    expect(await prisma.paymentAttempt.count({ where: { bookingId: closedBooking.id } })).toBe(0);
  });

  it('persists FAILED for definitive 4xx provider rejection', async () => {
    const hold = await createHold(customerAToken, [seatIds[5]]);
    const client = createMockClient({
      createOrder: vi.fn<RazorpayClient['createOrder']>().mockRejectedValue(
        new RazorpayProviderError({
          statusCode: 400,
          providerCode: 'BAD_REQUEST_ERROR',
          providerDescription: 'invalid order amount',
        }),
      ),
    });

    const res = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: hold.id,
      idempotencyKey: makeKey('provider-fail'),
      client,
      keyId: MOCK_KEY_ID,
    });

    expect(res.status).toBe(422);
    expect(res.body.error).toBe('PAYMENT_ORDER_FAILED');

    const attempts = await prisma.paymentAttempt.findMany({ where: { bookingId: hold.id } });
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status).toBe('FAILED');
    expect(attempts[0].failureCode).toBe('BAD_REQUEST_ERROR');
  });

  it('reconciles timeout when exactly one matching order is found', async () => {
    const hold = await createHold(customerAToken, [seatIds[6]]);
    let capturedReceipt = '';

    const client = createMockClient({
      createOrder: vi.fn<RazorpayClient['createOrder']>().mockImplementation(async (input) => {
        capturedReceipt = input.receipt;
        throw new RazorpayNetworkError('TIMEOUT', 'Timed out waiting for Razorpay');
      }),
      fetchOrdersByReceipt: vi
        .fn<RazorpayClient['fetchOrdersByReceipt']>()
        .mockImplementation(async (receipt) => [
          makeOrder({
            id: `order_${runId}_reconciled`,
            amount: 200000,
            currency: 'INR',
            receipt,
          }),
        ]),
    });

    const res = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: hold.id,
      idempotencyKey: makeKey('reconcile-one'),
      client,
      keyId: MOCK_KEY_ID,
    });

    expect(res.status).toBe(200);
    const body = res.body as { paymentAttempt: { id: string; status: string; providerOrderId: string } };
    expect(body.paymentAttempt.id).toBe(capturedReceipt);
    expect(body.paymentAttempt.status).toBe('ORDER_CREATED');
    expect(body.paymentAttempt.providerOrderId).toBe(`order_${runId}_reconciled`);
  });

  it('keeps attempt ORDER_CREATION_UNCERTAIN when reconciliation finds 0 or multiple matching orders', async () => {
    const holdZero = await createHold(customerAToken, [seatIds[7]]);
    const createZero = vi
      .fn<RazorpayClient['createOrder']>()
      .mockRejectedValue(new RazorpayNetworkError('TIMEOUT', 'timeout'));
    const clientZero = createMockClient({
      createOrder: createZero,
      fetchOrdersByReceipt: vi.fn<RazorpayClient['fetchOrdersByReceipt']>().mockResolvedValue([]),
    });

    const keyZero = makeKey('reconcile-zero');
    const resZero = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: holdZero.id,
      idempotencyKey: keyZero,
      client: clientZero,
      keyId: MOCK_KEY_ID,
    });
    expect(resZero.status).toBe(503);
    expect(resZero.body.error).toBe('PAYMENT_ORDER_UNCERTAIN');

    // Retrying same key reconciles again without calling createOrder a second time
    const retryZero = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: holdZero.id,
      idempotencyKey: keyZero,
      client: clientZero,
      keyId: MOCK_KEY_ID,
    });
    expect(retryZero.status).toBe(503);
    expect(createZero).toHaveBeenCalledTimes(1);

    const holdMulti = await createHold(customerAToken, [seatIds[8]]);
    const clientMulti = createMockClient({
      createOrder: vi
        .fn<RazorpayClient['createOrder']>()
        .mockRejectedValue(new RazorpayNetworkError('NETWORK_ERROR', 'connection dropped')),
      fetchOrdersByReceipt: vi
        .fn<RazorpayClient['fetchOrdersByReceipt']>()
        .mockImplementation(async (receipt) => [
          makeOrder({ id: `order_${runId}_dup1`, amount: 200000, currency: 'INR', receipt }),
          makeOrder({ id: `order_${runId}_dup2`, amount: 200000, currency: 'INR', receipt }),
        ]),
    });

    const resMulti = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: holdMulti.id,
      idempotencyKey: makeKey('reconcile-multi'),
      client: clientMulti,
      keyId: MOCK_KEY_ID,
    });
    expect(resMulti.status).toBe(409);
    expect(resMulti.body.error).toBe('PAYMENT_ORDER_AMBIGUOUS');

    const dbMulti = await prisma.paymentAttempt.findFirstOrThrow({
      where: { bookingId: holdMulti.id },
    });
    expect(dbMulti.status).toBe('ORDER_CREATION_UNCERTAIN');
    expect(dbMulti.providerOrderId).toBeNull();
  });

  it('prevents concurrent requests (same key AND different keys) from issuing duplicate provider orders', async () => {
    const hold = await createHold(customerAToken, [seatIds[9]]);
    const sharedKey = makeKey('concurrent-same-key');

    let releaseRemoteCall!: () => void;
    const remoteGate = new Promise<void>((resolve) => {
      releaseRemoteCall = resolve;
    });

    const createOrder = vi.fn<RazorpayClient['createOrder']>().mockImplementation(async (input) => {
      await remoteGate;
      return makeOrder({
        id: `order_${runId}_conc`,
        amount: input.amountMinor,
        currency: input.currencyCode,
        receipt: input.receipt,
      });
    });

    const client = createMockClient({ createOrder });

    const req1Promise = createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: hold.id,
      idempotencyKey: sharedKey,
      client,
      keyId: MOCK_KEY_ID,
    });

    // Wait briefly so req1 commits Phase A and enters the mocked network call
    await new Promise((r) => setTimeout(r, 80));

    const [sameKeyRes, diffKeyRes] = await Promise.all([
      createOrReconcilePaymentOrder({
        userId: customerAId,
        bookingId: hold.id,
        idempotencyKey: sharedKey,
        client,
        keyId: MOCK_KEY_ID,
      }),
      createOrReconcilePaymentOrder({
        userId: customerAId,
        bookingId: hold.id,
        idempotencyKey: makeKey('concurrent-diff-key'),
        client,
        keyId: MOCK_KEY_ID,
      }),
    ]);

    expect(sameKeyRes.status).toBe(409);
    expect(sameKeyRes.body.error).toBe('PAYMENT_ORDER_IN_PROGRESS');
    expect(diffKeyRes.status).toBe(409);
    expect(diffKeyRes.body.error).toBe('PAYMENT_ORDER_IN_PROGRESS');

    releaseRemoteCall();
    const req1Result = await req1Promise;

    expect(req1Result.status).toBe(201);
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(await prisma.paymentAttempt.count({ where: { bookingId: hold.id } })).toBe(1);
  });

  it('enforces at most one active attempt per booking across different keys (reuse, reconcile, failed retry, progressed block)', async () => {
    // 1. Different key reuses an existing ORDER_CREATED attempt
    const holdReuse = await createHold(customerAToken, [seatIds[10]]);
    const createReuse = vi.fn<RazorpayClient['createOrder']>().mockImplementation(async (input) =>
      makeOrder({
        id: `order_${runId}_single_active`,
        amount: input.amountMinor,
        currency: input.currencyCode,
        receipt: input.receipt,
      }),
    );
    const reuseClient = createMockClient({ createOrder: createReuse });

    const first = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: holdReuse.id,
      idempotencyKey: makeKey('diff-key-1'),
      client: reuseClient,
      keyId: MOCK_KEY_ID,
    });
    const second = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: holdReuse.id,
      idempotencyKey: makeKey('diff-key-2'),
      client: reuseClient,
      keyId: MOCK_KEY_ID,
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(createReuse).toHaveBeenCalledTimes(1);
    expect(
      (second.body as { paymentAttempt: { providerOrderId: string } }).paymentAttempt
        .providerOrderId,
    ).toBe(`order_${runId}_single_active`);
    expect(await prisma.paymentAttempt.count({ where: { bookingId: holdReuse.id } })).toBe(1);

    // 2. Partial unique index blocks inserting a second non-FAILED attempt directly in Postgres
    await expect(
      prisma.paymentAttempt.create({
        data: {
          bookingId: holdReuse.id,
          idempotencyKey: makeKey('direct-dup-active'),
          amountMinor: 200000,
          currencyCode: 'INR',
          status: 'CREATING_ORDER',
        },
      }),
    ).rejects.toThrow();

    // 3. Different key against ORDER_CREATION_UNCERTAIN reconciles rather than duplicating
    const holdUncertain = await createHold(customerAToken, [seatIds[13]]);
    const createUncertain = vi
      .fn<RazorpayClient['createOrder']>()
      .mockRejectedValue(new RazorpayNetworkError('TIMEOUT', 'timeout'));
    const uncertainClient = createMockClient({
      createOrder: createUncertain,
      fetchOrdersByReceipt: vi
        .fn<RazorpayClient['fetchOrdersByReceipt']>()
        .mockResolvedValueOnce([])
        .mockImplementationOnce(async (receipt) => [
          makeOrder({
            id: `order_${runId}_reconciled_diff_key`,
            amount: 200000,
            currency: 'INR',
            receipt,
          }),
        ]),
    });

    const firstUnc = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: holdUncertain.id,
      idempotencyKey: makeKey('unc-key-1'),
      client: uncertainClient,
      keyId: MOCK_KEY_ID,
    });
    expect(firstUnc.status).toBe(503);

    const secondUnc = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: holdUncertain.id,
      idempotencyKey: makeKey('unc-key-2'),
      client: uncertainClient,
      keyId: MOCK_KEY_ID,
    });
    expect(secondUnc.status).toBe(200);
    expect(createUncertain).toHaveBeenCalledTimes(1);
    expect(await prisma.paymentAttempt.count({ where: { bookingId: holdUncertain.id } })).toBe(1);

    // 4. A FAILED attempt permits a new attempt with a new idempotency key
    const holdRetry = await createHold(customerAToken, [seatIds[14]]);
    const retryClient = createMockClient({
      createOrder: vi
        .fn<RazorpayClient['createOrder']>()
        .mockRejectedValueOnce(
          new RazorpayProviderError({
            statusCode: 400,
            providerCode: 'BAD_REQUEST_ERROR',
            providerDescription: 'transient rejection',
          }),
        )
        .mockImplementationOnce(async (input) =>
          makeOrder({
            id: `order_${runId}_after_failed`,
            amount: input.amountMinor,
            currency: input.currencyCode,
            receipt: input.receipt,
          }),
        ),
    });

    const failedRes = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: holdRetry.id,
      idempotencyKey: makeKey('fail-first'),
      client: retryClient,
      keyId: MOCK_KEY_ID,
    });
    expect(failedRes.status).toBe(422);

    const retriedRes = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: holdRetry.id,
      idempotencyKey: makeKey('retry-after-fail'),
      client: retryClient,
      keyId: MOCK_KEY_ID,
    });
    expect(retriedRes.status).toBe(201);
    expect(await prisma.paymentAttempt.count({ where: { bookingId: holdRetry.id } })).toBe(2);

    // 5. AUTHORIZED and CAPTURED child PaymentTransactions prevent another checkout/order
    for (const [idx, progressedStatus] of (['AUTHORIZED', 'CAPTURED'] as const).entries()) {
      const holdProg = await createHold(customerAToken, [seatIds[15 + idx]]);
      const parentOrder = await prisma.paymentAttempt.create({
        data: {
          bookingId: holdProg.id,
          idempotencyKey: makeKey(`prog-${progressedStatus}`),
          providerOrderId: `order_${runId}_${progressedStatus}`,
          amountMinor: 200000,
          currencyCode: 'INR',
          status: 'ORDER_CREATED',
        },
      });
      await prisma.paymentTransaction.create({
        data: {
          paymentAttemptId: parentOrder.id,
          providerPaymentId: `pay_${runId}_${progressedStatus}`,
          amountMinor: 200000,
          currencyCode: 'INR',
          status: progressedStatus,
          ...(progressedStatus === 'CAPTURED' ? { capturedAt: new Date() } : {}),
        },
      });
      const progCreate = vi.fn<RazorpayClient['createOrder']>();
      const progRes = await createOrReconcilePaymentOrder({
        userId: customerAId,
        bookingId: holdProg.id,
        idempotencyKey: makeKey(`prog-new-key-${progressedStatus}`),
        client: createMockClient({ createOrder: progCreate }),
        keyId: MOCK_KEY_ID,
      });
      expect(progRes.status).toBe(409);
      expect(progRes.body.error).toBe('PAYMENT_ATTEMPT_ALREADY_PROGRESSED');
      expect(progCreate).not.toHaveBeenCalled();
    }

    // 5b. Existing ORDER_CREATED order IS reused after failed child PaymentTransactions
    const holdFailedTx = await createHold(customerAToken, [seatIds[17]]);
    const parentFailedTx = await prisma.paymentAttempt.create({
      data: {
        bookingId: holdFailedTx.id,
        idempotencyKey: makeKey('failed-tx-order'),
        providerOrderId: `order_${runId}_retryable`,
        amountMinor: 200000,
        currencyCode: 'INR',
        status: 'ORDER_CREATED',
      },
    });
    await prisma.paymentTransaction.createMany({
      data: [
        {
          paymentAttemptId: parentFailedTx.id,
          providerPaymentId: `pay_${runId}_fail_1`,
          amountMinor: 200000,
          currencyCode: 'INR',
          status: 'FAILED',
          failureCode: 'BAD_REQUEST_ERROR',
          failureDescription: 'Card declined',
        },
        {
          paymentAttemptId: parentFailedTx.id,
          providerPaymentId: `pay_${runId}_fail_2`,
          amountMinor: 200000,
          currencyCode: 'INR',
          status: 'FAILED',
          failureCode: 'GATEWAY_ERROR',
          failureDescription: 'UPI timed out',
        },
      ],
    });
    const retryCreate = vi.fn<RazorpayClient['createOrder']>();
    const reusedAfterFail = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: holdFailedTx.id,
      idempotencyKey: makeKey('reuse-after-failed-tx'),
      client: createMockClient({ createOrder: retryCreate }),
      keyId: MOCK_KEY_ID,
    });
    expect(reusedAfterFail.status).toBe(200);
    expect(retryCreate).not.toHaveBeenCalled();
    expect(
      (reusedAfterFail.body as { paymentAttempt: { providerOrderId: string } }).paymentAttempt
        .providerOrderId,
    ).toBe(`order_${runId}_retryable`);

    // 6. Expire booking WHILE provider createOrder is in progress
    const expiringHold = await createHold(customerAToken, [seatIds[11]]);
    const expiringClient = createMockClient({
      createOrder: vi.fn<RazorpayClient['createOrder']>().mockImplementation(async (input) => {
        const past = new Date(Date.now() - 10_000);
        await prisma.booking.update({
          where: { id: expiringHold.id },
          data: { expiresAt: past },
        });
        await prisma.showSeat.update({
          where: { showtimeId_seatId: { showtimeId, seatId: seatIds[11] } },
          data: { holdExpiresAt: past },
        });
        return makeOrder({
          id: `order_${runId}_expired_inflight`,
          amount: input.amountMinor,
          currency: input.currencyCode,
          receipt: input.receipt,
        });
      }),
    });

    const expiredRes = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: expiringHold.id,
      idempotencyKey: makeKey('expire-inflight'),
      client: expiringClient,
      keyId: MOCK_KEY_ID,
    });
    expect(expiredRes.status).toBe(409);
    expect(expiredRes.body.error).toBe('HOLD_EXPIRED');
    expect(expiredRes.body.checkout).toBeUndefined();

    // Provider order ID is still saved for audit/reconciliation
    const dbExpiredAttempt = await prisma.paymentAttempt.findFirstOrThrow({
      where: { bookingId: expiringHold.id },
    });
    expect(dbExpiredAttempt.status).toBe('ORDER_CREATED');
    expect(dbExpiredAttempt.providerOrderId).toBe(`order_${runId}_expired_inflight`);
  });

  it('rejects provider order response with mismatched amount, currency, or receipt', async () => {
    const hold = await createHold(customerAToken, [seatIds[12]]);
    const client = createMockClient({
      createOrder: vi.fn<RazorpayClient['createOrder']>().mockImplementation(async (input) =>
        makeOrder({
          id: `order_${runId}_mismatch`,
          amount: input.amountMinor + 500, // mismatched amount!
          currency: input.currencyCode,
          receipt: input.receipt,
        }),
      ),
    });

    const res = await createOrReconcilePaymentOrder({
      userId: customerAId,
      bookingId: hold.id,
      idempotencyKey: makeKey('mismatch'),
      client,
      keyId: MOCK_KEY_ID,
    });

    expect(res.status).toBe(502);
    expect(res.body.error).toBe('PAYMENT_ORDER_MISMATCH');

    const dbAttempt = await prisma.paymentAttempt.findFirstOrThrow({
      where: { bookingId: hold.id },
    });
    expect(dbAttempt.status).toBe('ORDER_CREATION_UNCERTAIN');
    expect(dbAttempt.failureCode).toBe('PROVIDER_ORDER_MISMATCH');
  });
});
