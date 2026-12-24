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
import { verifyCheckoutPayment } from '../modules/payments/payment-verification.service.js';
import {
  RazorpayNetworkError,
  type RazorpayClient,
  type RazorpayOrder,
  type RazorpayPayment,
} from '../modules/payments/razorpay.client.js';

const app = createApp();
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const MOCK_KEY_ID = 'rzp_test_mockVerifyKey';
const MOCK_KEY_SECRET = 'mock_verify_secret_not_real';

let organizerId = '';
let organizerToken = '';
let customerAId = '';
let customerAToken = '';
let customerBToken = '';
let venueId = '';
let showtimeId = '';
let seatIds: string[] = [];

function makeKey(label: string): string {
  return `m3-pv-${label}-${runId}-${crypto.randomUUID()}`;
}

function signCheckout(orderId: string, paymentId: string, secret = MOCK_KEY_SECRET): string {
  return crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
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

async function createHoldAndOrder(token: string, userId: string, targetSeatIds: string[]) {
  const holdRes = await request(app)
    .post(`/api/shows/${showtimeId}/holds`)
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', makeKey('hold'))
    .send({ seatIds: targetSeatIds });
  expect(holdRes.status).toBe(201);
  const booking = holdRes.body.booking as { id: string; totalMinor: number };

  const orderClient = createMockClient();
  const orderRes = await createOrReconcilePaymentOrder({
    userId,
    bookingId: booking.id,
    idempotencyKey: makeKey('order'),
    client: orderClient,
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
  const orgPassword = 'VerifyOrg!123';
  const organizer = await prisma.user.create({
    data: {
      name: 'Verify Organizer',
      email: `m3-pv-org-${runId}@stagecraft.local`,
      passwordHash: await hashPassword(orgPassword),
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
      name: 'Customer Verify A',
      email: `m3-pv-a-${runId}@stagecraft.local`,
      password: 'CustVerifyAlpha!123',
    });
  customerAId = regA.body.user.id as string;
  customerAToken = regA.body.accessToken as string;

  const regB = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Customer Verify B',
      email: `m3-pv-b-${runId}@stagecraft.local`,
      password: 'CustVerifyBeta!123',
    });
  customerBToken = regB.body.accessToken as string;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Verify Hall ${runId}`,
      city: 'Bengaluru',
      address: 'Residency Road, Bengaluru',
    },
  });
  venueId = venue.id;

  const seats = await Promise.all(
    Array.from({ length: 18 }, (_, idx) =>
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
      slug: `verify-event-${runId}`,
      title: 'Verification Symphony',
      category: 'Classical & Jazz',
      description: 'Tests Razorpay verification, atomic confirmation, and refunds.',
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
    where: { email: { startsWith: 'm3-pv-' } },
  });
  await disconnectPrisma();
});

describe('M3 Real Payments Step 2C — Payment Verification & Atomic Confirmation', () => {
  it('route enforces auth, role, and strict request body schema', async () => {
    const { booking } = await createHoldAndOrder(customerAToken, customerAId, [seatIds[0]]);

    expect(
      (await request(app).post(`/api/bookings/${booking.id}/payments/verify`)).status,
    ).toBe(401);

    expect(
      (
        await request(app)
          .post(`/api/bookings/${booking.id}/payments/verify`)
          .set('Authorization', `Bearer ${organizerToken}`)
          .send({
            razorpay_order_id: 'order_1',
            razorpay_payment_id: 'pay_1',
            razorpay_signature: 'a'.repeat(64),
          })
      ).status,
    ).toBe(403);

    const extraField = await request(app)
      .post(`/api/bookings/${booking.id}/payments/verify`)
      .set('Authorization', `Bearer ${customerAToken}`)
      .send({
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'a'.repeat(64),
        amountMinor: 1,
      });
    expect(extraField.status).toBe(400);
    expect(extraField.body.error).toBe('VALIDATION_ERROR');
  });

  it('rejects invalid signature, mismatched order ID, payment ID, provider order, amount, and currency without mutating state', async () => {
    const { booking, attempt } = await createHoldAndOrder(customerAToken, customerAId, [seatIds[1]]);
    const payId = `pay_${runId}_checks`;
    const validSig = signCheckout(attempt.providerOrderId, payId);
    const fetchPayment = vi.fn<RazorpayClient['fetchPayment']>();

    // Invalid signature
    const badSig = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: attempt.providerOrderId,
      razorpayPaymentId: payId,
      razorpaySignature: signCheckout(attempt.providerOrderId, payId, 'wrong_secret'),
      client: createMockClient({ fetchPayment }),
      keySecret: MOCK_KEY_SECRET,
    });
    expect(badSig.status).toBe(400);
    expect(badSig.body.error).toBe('INVALID_PAYMENT_SIGNATURE');
    expect(fetchPayment).not.toHaveBeenCalled();

    // Browser-supplied order ID mismatch
    const badBrowserOrder = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: 'order_spoofed_by_browser',
      razorpayPaymentId: payId,
      razorpaySignature: validSig,
      client: createMockClient({ fetchPayment }),
      keySecret: MOCK_KEY_SECRET,
    });
    expect(badBrowserOrder.status).toBe(400);
    expect(badBrowserOrder.body.error).toBe('PAYMENT_ORDER_MISMATCH');

    // Payment ID mismatch from provider
    const badPayId = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: attempt.providerOrderId,
      razorpayPaymentId: payId,
      razorpaySignature: validSig,
      client: createMockClient({
        fetchPayment: vi
          .fn<RazorpayClient['fetchPayment']>()
          .mockResolvedValue(makePayment({ id: 'pay_different', order_id: attempt.providerOrderId })),
      }),
      keySecret: MOCK_KEY_SECRET,
    });
    expect(badPayId.status).toBe(400);
    expect(badPayId.body.error).toBe('PAYMENT_ID_MISMATCH');

    // Provider order ID mismatch
    const badProvOrder = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: attempt.providerOrderId,
      razorpayPaymentId: payId,
      razorpaySignature: validSig,
      client: createMockClient({
        fetchPayment: vi
          .fn<RazorpayClient['fetchPayment']>()
          .mockResolvedValue(makePayment({ id: payId, order_id: 'order_other' })),
      }),
      keySecret: MOCK_KEY_SECRET,
    });
    expect(badProvOrder.status).toBe(400);
    expect(badProvOrder.body.error).toBe('PROVIDER_ORDER_MISMATCH');

    // Amount mismatch
    const badAmount = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: attempt.providerOrderId,
      razorpayPaymentId: payId,
      razorpaySignature: validSig,
      client: createMockClient({
        fetchPayment: vi
          .fn<RazorpayClient['fetchPayment']>()
          .mockResolvedValue(
            makePayment({ id: payId, order_id: attempt.providerOrderId, amount: 100 }),
          ),
      }),
      keySecret: MOCK_KEY_SECRET,
    });
    expect(badAmount.status).toBe(400);
    expect(badAmount.body.error).toBe('PAYMENT_AMOUNT_MISMATCH');

    // Currency mismatch
    const badCurrency = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: attempt.providerOrderId,
      razorpayPaymentId: payId,
      razorpaySignature: validSig,
      client: createMockClient({
        fetchPayment: vi
          .fn<RazorpayClient['fetchPayment']>()
          .mockResolvedValue(
            makePayment({ id: payId, order_id: attempt.providerOrderId, currency: 'USD' }),
          ),
      }),
      keySecret: MOCK_KEY_SECRET,
    });
    expect(badCurrency.status).toBe(400);
    expect(badCurrency.body.error).toBe('PAYMENT_CURRENCY_MISMATCH');

    // Status / captured flag inconsistency
    const badFlag = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: attempt.providerOrderId,
      razorpayPaymentId: payId,
      razorpaySignature: validSig,
      client: createMockClient({
        fetchPayment: vi
          .fn<RazorpayClient['fetchPayment']>()
          .mockResolvedValue(
            makePayment({ id: payId, order_id: attempt.providerOrderId, status: 'captured', captured: false }),
          ),
      }),
      keySecret: MOCK_KEY_SECRET,
    });
    expect(badFlag.status).toBe(409);
    expect(badFlag.body.error).toBe('PAYMENT_STATUS_INCONSISTENT');

    // Booking remains PENDING_HOLD and zero PaymentTransaction rows exist
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe(
      'PENDING_HOLD',
    );
    expect(await prisma.paymentTransaction.count({ where: { paymentAttemptId: attempt.id } })).toBe(0);
  });

  it('handles provider timeout without falsely confirming the booking', async () => {
    const { booking, attempt } = await createHoldAndOrder(customerAToken, customerAId, [seatIds[2]]);
    const payId = `pay_${runId}_timeout`;

    const res = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: attempt.providerOrderId,
      razorpayPaymentId: payId,
      razorpaySignature: signCheckout(attempt.providerOrderId, payId),
      client: createMockClient({
        fetchPayment: vi
          .fn<RazorpayClient['fetchPayment']>()
          .mockRejectedValue(new RazorpayNetworkError('TIMEOUT', 'timed out')),
      }),
      keySecret: MOCK_KEY_SECRET,
    });

    expect(res.status).toBe(503);
    expect(res.body.error).toBe('PAYMENT_VERIFICATION_UNAVAILABLE');
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe(
      'PENDING_HOLD',
    );
  });

  it('records FAILED payment without failing parent order, keeps AUTHORIZED pending, and confirms on CAPTURED', async () => {
    const { booking, attempt } = await createHoldAndOrder(customerAToken, customerAId, [seatIds[3]]);
    const failPayId = `pay_${runId}_fail`;
    const authPayId = `pay_${runId}_auth`;

    // FAILED payment
    const failRes = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: attempt.providerOrderId,
      razorpayPaymentId: failPayId,
      razorpaySignature: signCheckout(attempt.providerOrderId, failPayId),
      client: createMockClient({
        fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
          makePayment({
            id: failPayId,
            order_id: attempt.providerOrderId,
            status: 'failed',
            captured: false,
            error_code: 'BAD_REQUEST_ERROR',
            error_description: 'Card declined',
          }),
        ),
      }),
      keySecret: MOCK_KEY_SECRET,
    });
    expect(failRes.status).toBe(402);
    expect(failRes.body.outcome).toBe('PAYMENT_FAILED');

    // Parent order stays ORDER_CREATED!
    expect(
      (await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).status,
    ).toBe('ORDER_CREATED');

    // AUTHORIZED payment does not confirm
    const authRes = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: attempt.providerOrderId,
      razorpayPaymentId: authPayId,
      razorpaySignature: signCheckout(attempt.providerOrderId, authPayId),
      client: createMockClient({
        fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
          makePayment({
            id: authPayId,
            order_id: attempt.providerOrderId,
            status: 'authorized',
            captured: false,
          }),
        ),
      }),
      keySecret: MOCK_KEY_SECRET,
    });
    expect(authRes.status).toBe(202);
    expect(authRes.body.outcome).toBe('PAYMENT_PENDING_CAPTURE');
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe(
      'PENDING_HOLD',
    );

    // Same payment later advances AUTHORIZED -> CAPTURED and confirms atomically
    const capRes = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: attempt.providerOrderId,
      razorpayPaymentId: authPayId,
      razorpaySignature: signCheckout(attempt.providerOrderId, authPayId),
      client: createMockClient({
        fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
          makePayment({
            id: authPayId,
            order_id: attempt.providerOrderId,
            status: 'captured',
            captured: true,
          }),
        ),
      }),
      keySecret: MOCK_KEY_SECRET,
    });
    expect(capRes.status).toBe(200);
    expect(capRes.body.outcome).toBe('CONFIRMED');
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe(
      'CONFIRMED',
    );
    const dbSeat = await prisma.showSeat.findFirstOrThrow({
      where: { showtimeId, seatId: seatIds[3] },
    });
    expect(dbSeat.status).toBe('BOOKED');
    expect(dbSeat.holdExpiresAt).toBeNull();

    // Duplicate verification of same captured payment is an idempotent no-op
    const replayRes = await verifyCheckoutPayment({
      userId: customerAId,
      bookingId: booking.id,
      razorpayOrderId: attempt.providerOrderId,
      razorpayPaymentId: authPayId,
      razorpaySignature: signCheckout(attempt.providerOrderId, authPayId),
      client: createMockClient({
        fetchPayment: vi.fn<RazorpayClient['fetchPayment']>().mockResolvedValue(
          makePayment({
            id: authPayId,
            order_id: attempt.providerOrderId,
            status: 'captured',
            captured: true,
          }),
        ),
      }),
      keySecret: MOCK_KEY_SECRET,
    });
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.outcome).toBe('ALREADY_CONFIRMED');
    expect(
      await prisma.refund.count({
        where: { paymentTransaction: { paymentAttemptId: attempt.id } },
      }),
    ).toBe(0);
  });

  it('creates DUPLICATE_CAPTURE refund for a second captured payment on an already-confirmed booking', async () => {
    const { booking, attempt } = await createHoldAndOrder(customerAToken, customerAId, [seatIds[4]]);
    const pay1 = `pay_${runId}_cap1`;
    const pay2 = `pay_${runId}_cap2`;

    const first = await processVerifiedProviderPayment({
      bookingId: booking.id,
      paymentAttemptId: attempt.id,
      expectedOrderId: attempt.providerOrderId,
      providerPayment: makePayment({ id: pay1, order_id: attempt.providerOrderId }),
    });
    expect(first.body.outcome).toBe('CONFIRMED');

    const second = await processVerifiedProviderPayment({
      bookingId: booking.id,
      paymentAttemptId: attempt.id,
      expectedOrderId: attempt.providerOrderId,
      providerPayment: makePayment({ id: pay2, order_id: attempt.providerOrderId }),
    });
    expect(second.status).toBe(200);
    expect(second.body.outcome).toBe('DUPLICATE_CAPTURE_REFUND_PENDING');

    const refunds = await prisma.refund.findMany({
      where: { paymentTransaction: { providerPaymentId: pay2 } },
    });
    expect(refunds).toHaveLength(1);
    expect(refunds[0].reason).toBe('DUPLICATE_CAPTURE');
    expect(refunds[0].amountMinor).toBe(200000);

    // Repeating duplicate capture notification does not create a second refund
    const secondReplay = await processVerifiedProviderPayment({
      bookingId: booking.id,
      paymentAttemptId: attempt.id,
      expectedOrderId: attempt.providerOrderId,
      providerPayment: makePayment({ id: pay2, order_id: attempt.providerOrderId }),
    });
    expect(secondReplay.body.outcome).toBe('DUPLICATE_CAPTURE_REFUND_PENDING');
    expect(
      await prisma.refund.count({
        where: { paymentTransaction: { providerPaymentId: pay2 } },
      }),
    ).toBe(1);
  });

  it('creates LATE_CAPTURE_HOLD_UNAVAILABLE refund when hold expired or seat was reclaimed by another booking', async () => {
    const { booking, attempt } = await createHoldAndOrder(customerAToken, customerAId, [seatIds[5]]);
    const past = new Date(Date.now() - 10_000);
    await prisma.booking.update({ where: { id: booking.id }, data: { expiresAt: past } });
    await prisma.showSeat.update({
      where: { showtimeId_seatId: { showtimeId, seatId: seatIds[5] } },
      data: { holdExpiresAt: past },
    });

    // Customer B reclaims the expired seat
    const reclaimRes = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerBToken}`)
      .set('Idempotency-Key', makeKey('reclaim-b'))
      .send({ seatIds: [seatIds[5]] });
    expect(reclaimRes.status).toBe(201);
    const bookingBId = reclaimRes.body.booking.id as string;

    const latePayId = `pay_${runId}_late`;
    const res = await processVerifiedProviderPayment({
      bookingId: booking.id,
      paymentAttemptId: attempt.id,
      expectedOrderId: attempt.providerOrderId,
      providerPayment: makePayment({ id: latePayId, order_id: attempt.providerOrderId }),
    });

    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('LATE_CAPTURE_REFUND_PENDING');

    // Customer A's booking is EXPIRED and Customer B's seat ownership is untouched!
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe(
      'EXPIRED',
    );
    const seatAfter = await prisma.showSeat.findFirstOrThrow({
      where: { showtimeId, seatId: seatIds[5] },
    });
    expect(seatAfter.status).toBe('HELD');
    expect(seatAfter.currentBookingId).toBe(bookingBId);

    const refunds = await prisma.refund.findMany({
      where: { paymentTransaction: { providerPaymentId: latePayId } },
    });
    expect(refunds).toHaveLength(1);
    expect(refunds[0].reason).toBe('LATE_CAPTURE_HOLD_UNAVAILABLE');
  });

  it('handles concurrent verification of the same payment and concurrent different captured payments safely', async () => {
    // 1. Concurrent verification of the SAME payment
    const sameCase = await createHoldAndOrder(customerAToken, customerAId, [seatIds[6]]);
    const samePayId = `pay_${runId}_conc_same`;

    const sameResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        processVerifiedProviderPayment({
          bookingId: sameCase.booking.id,
          paymentAttemptId: sameCase.attempt.id,
          expectedOrderId: sameCase.attempt.providerOrderId,
          providerPayment: makePayment({ id: samePayId, order_id: sameCase.attempt.providerOrderId }),
        }),
      ),
    );
    expect(sameResults.filter((r) => r.body.outcome === 'CONFIRMED')).toHaveLength(1);
    expect(sameResults.filter((r) => r.body.outcome === 'ALREADY_CONFIRMED')).toHaveLength(4);
    expect(
      await prisma.paymentTransaction.count({ where: { paymentAttemptId: sameCase.attempt.id } }),
    ).toBe(1);
    expect(
      await prisma.refund.count({
        where: { paymentTransaction: { paymentAttemptId: sameCase.attempt.id } },
      }),
    ).toBe(0);

    // 2. Concurrent DIFFERENT captured payments for the SAME booking
    const diffCase = await createHoldAndOrder(customerAToken, customerAId, [seatIds[7]]);
    const payA = `pay_${runId}_conc_a`;
    const payB = `pay_${runId}_conc_b`;

    const [resA, resB] = await Promise.all([
      processVerifiedProviderPayment({
        bookingId: diffCase.booking.id,
        paymentAttemptId: diffCase.attempt.id,
        expectedOrderId: diffCase.attempt.providerOrderId,
        providerPayment: makePayment({ id: payA, order_id: diffCase.attempt.providerOrderId }),
      }),
      processVerifiedProviderPayment({
        bookingId: diffCase.booking.id,
        paymentAttemptId: diffCase.attempt.id,
        expectedOrderId: diffCase.attempt.providerOrderId,
        providerPayment: makePayment({ id: payB, order_id: diffCase.attempt.providerOrderId }),
      }),
    ]);

    const outcomes = [resA.body.outcome, resB.body.outcome].sort();
    expect(outcomes).toEqual(['CONFIRMED', 'DUPLICATE_CAPTURE_REFUND_PENDING']);
    expect(
      await prisma.paymentTransaction.count({ where: { paymentAttemptId: diffCase.attempt.id } }),
    ).toBe(2);
    expect(
      await prisma.refund.count({
        where: { paymentTransaction: { paymentAttemptId: diffCase.attempt.id } },
      }),
    ).toBe(1);
  });

  it('prevents cumulative refund total from exceeding the captured payment amount', async () => {
    const { booking, attempt } = await createHoldAndOrder(customerAToken, customerAId, [seatIds[8]]);
    const payId = `pay_${runId}_refund_cap`;

    await processVerifiedProviderPayment({
      bookingId: booking.id,
      paymentAttemptId: attempt.id,
      expectedOrderId: attempt.providerOrderId,
      providerPayment: makePayment({ id: payId, order_id: attempt.providerOrderId }),
    });

    const txRow = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { providerPaymentId: payId },
    });

    await prisma.$transaction((tx) =>
      createRefundRecordForTransaction(tx, {
        paymentTransactionId: txRow.id,
        amountMinor: 120000,
        currencyCode: 'INR',
        reason: 'Partial refund 1',
        idempotencyKey: makeKey('ref-cap-1'),
      }),
    );

    await expect(
      prisma.$transaction((tx) =>
        createRefundRecordForTransaction(tx, {
          paymentTransactionId: txRow.id,
          amountMinor: 90000,
          currencyCode: 'INR',
          reason: 'Exceeds remaining 80000',
          idempotencyKey: makeKey('ref-cap-2'),
        }),
      ),
    ).rejects.toThrow(/Total refund amount cannot exceed the captured payment amount/);
  });
});
