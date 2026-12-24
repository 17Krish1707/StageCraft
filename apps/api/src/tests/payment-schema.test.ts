import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let organizerId = '';
let customerId = '';
let venueId = '';
let showtimeId = '';
let bookingAId = '';
let bookingBId = '';

beforeAll(async () => {
  const passwordHash = await hashPassword('SchemaTest!123');
  const organizer = await prisma.user.create({
    data: {
      name: 'Payment Schema Organizer',
      email: `pay-schema-org-${runId}@stagecraft.local`,
      passwordHash,
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const customer = await prisma.user.create({
    data: {
      name: 'Payment Schema Customer',
      email: `pay-schema-cust-${runId}@stagecraft.local`,
      passwordHash,
      role: 'CUSTOMER',
    },
  });
  customerId = customer.id;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Payment Schema Hall ${runId}`,
      city: 'Mumbai',
      address: 'Nariman Point, Mumbai',
    },
  });
  venueId = venue.id;

  const event = await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: `pay-schema-event-${runId}`,
      title: 'Payment Schema Recital',
      category: 'Classical & Jazz',
      description: 'Validates PaymentAttempt, PaymentTransaction, Webhook, and Refund constraints.',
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

  const expiresAt = new Date(Date.now() + 300_000);
  const bookingA = await prisma.booking.create({
    data: {
      userId: customerId,
      showtimeId,
      status: 'PENDING_HOLD',
      totalMinor: 250000,
      currencyCode: 'INR',
      expiresAt,
    },
  });
  bookingAId = bookingA.id;

  const bookingB = await prisma.booking.create({
    data: {
      userId: customerId,
      showtimeId,
      status: 'PENDING_HOLD',
      totalMinor: 150000,
      currencyCode: 'INR',
      expiresAt,
    },
  });
  bookingBId = bookingB.id;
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
    await prisma.booking.deleteMany({ where: { showtimeId } });
  }
  if (venueId) {
    await prisma.event.deleteMany({ where: { venueId } });
    await prisma.venue.deleteMany({ where: { id: venueId } });
  }
  const userIds = [organizerId, customerId].filter(Boolean);
  if (userIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  await disconnectPrisma();
});

describe('Real Payments Database Foundation (Order + Transaction + Refund)', () => {
  it('applies expected defaults on PaymentAttempt (RAZORPAY, INR, CREATING_ORDER) and blocks second active order', async () => {
    const attempt = await prisma.paymentAttempt.create({
      data: {
        bookingId: bookingAId,
        idempotencyKey: `key-defaults-${runId}`,
        amountMinor: 250000,
      },
    });

    expect(attempt.provider).toBe('RAZORPAY');
    expect(attempt.currencyCode).toBe('INR');
    expect(attempt.status).toBe('CREATING_ORDER');
    expect(attempt.providerOrderId).toBeNull();
    expect(attempt.failureCode).toBeNull();
    expect(attempt.failureDescription).toBeNull();
    expect(attempt.updatedAt).toBeInstanceOf(Date);

    // Partial unique index still prevents a second non-FAILED PaymentAttempt on bookingAId
    await expect(
      prisma.paymentAttempt.create({
        data: {
          bookingId: bookingAId,
          idempotencyKey: `key-second-active-${runId}`,
          amountMinor: 250000,
          status: 'ORDER_CREATED',
        },
      }),
    ).rejects.toThrow();
  });

  it('rejects non-positive amount_minor on PaymentAttempt via CHECK constraint', async () => {
    await expect(
      prisma.paymentAttempt.create({
        data: {
          bookingId: bookingAId,
          idempotencyKey: `key-zero-${runId}`,
          amountMinor: 0,
          status: 'FAILED',
        },
      }),
    ).rejects.toThrow(/payment_attempts_amount_positive/);

    await expect(
      prisma.paymentAttempt.create({
        data: {
          bookingId: bookingAId,
          idempotencyKey: `key-neg-${runId}`,
          amountMinor: -100,
          status: 'FAILED',
        },
      }),
    ).rejects.toThrow(/payment_attempts_amount_positive/);
  });

  it('enforces unique (booking_id, idempotency_key) and allows FAILED attempts across retries', async () => {
    const sharedKey = `shared-key-${runId}`;

    await prisma.paymentAttempt.create({
      data: {
        bookingId: bookingAId,
        idempotencyKey: sharedKey,
        amountMinor: 250000,
        status: 'FAILED',
      },
    });

    await expect(
      prisma.paymentAttempt.create({
        data: {
          bookingId: bookingAId,
          idempotencyKey: sharedKey,
          amountMinor: 250000,
          status: 'FAILED',
        },
      }),
    ).rejects.toThrow();

    const otherBookingAttempt = await prisma.paymentAttempt.create({
      data: {
        bookingId: bookingBId,
        idempotencyKey: sharedKey,
        amountMinor: 150000,
        status: 'FAILED',
      },
    });
    expect(otherBookingAttempt.bookingId).toBe(bookingBId);

    // FAILED order creation still permits a new active PaymentAttempt on bookingBId
    const activeOrder = await prisma.paymentAttempt.create({
      data: {
        bookingId: bookingBId,
        idempotencyKey: `active-after-fail-${runId}`,
        providerOrderId: `order_${runId}_b_active`,
        amountMinor: 150000,
        status: 'ORDER_CREATED',
      },
    });
    expect(activeOrder.status).toBe('ORDER_CREATED');
  });

  it('supports multiple PaymentTransactions (failed, failed, captured) under one PaymentAttempt and enforces unique providerPaymentId', async () => {
    const order = await prisma.paymentAttempt.findFirstOrThrow({
      where: { bookingId: bookingBId, status: 'ORDER_CREATED' },
    });

    // Reject non-positive amount on PaymentTransaction
    await expect(
      prisma.paymentTransaction.create({
        data: {
          paymentAttemptId: order.id,
          providerPaymentId: `pay_${runId}_zero`,
          amountMinor: 0,
          status: 'FAILED',
        },
      }),
    ).rejects.toThrow(/payment_transactions_amount_positive/);

    // Two failed attempts under the same Razorpay Order
    await prisma.paymentTransaction.create({
      data: {
        paymentAttemptId: order.id,
        providerPaymentId: `pay_${runId}_tx_fail_1`,
        amountMinor: 150000,
        status: 'FAILED',
        failureCode: 'BAD_REQUEST_ERROR',
        failureDescription: 'Insufficient funds',
      },
    });
    await prisma.paymentTransaction.create({
      data: {
        paymentAttemptId: order.id,
        providerPaymentId: `pay_${runId}_tx_fail_2`,
        amountMinor: 150000,
        status: 'FAILED',
        failureCode: 'GATEWAY_ERROR',
        failureDescription: 'Bank timeout',
      },
    });

    // Followed by a successful CAPTURED transaction under the SAME order
    const capturedTx = await prisma.paymentTransaction.create({
      data: {
        paymentAttemptId: order.id,
        providerPaymentId: `pay_${runId}_tx_captured`,
        amountMinor: 150000,
        status: 'CAPTURED',
        capturedAt: new Date(),
      },
    });

    // Duplicate providerPaymentId rejected
    await expect(
      prisma.paymentTransaction.create({
        data: {
          paymentAttemptId: order.id,
          providerPaymentId: `pay_${runId}_tx_captured`,
          amountMinor: 150000,
          status: 'CAPTURED',
        },
      }),
    ).rejects.toThrow();

    const txCount = await prisma.paymentTransaction.count({
      where: { paymentAttemptId: order.id },
    });
    expect(txCount).toBe(3);

    // Parent PaymentAttempt remains ORDER_CREATED (not FAILED)
    const reloadedOrder = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: order.id } });
    expect(reloadedOrder.status).toBe('ORDER_CREATED');

    // Reject zero/negative refund amount
    await expect(
      prisma.refund.create({
        data: {
          paymentTransactionId: capturedTx.id,
          idempotencyKey: `ref-zero-${runId}`,
          amountMinor: 0,
          reason: 'Late capture after hold expiry',
        },
      }),
    ).rejects.toThrow(/refunds_amount_positive/);

    // Multiple refunds can reference the same PaymentTransaction
    const refund1 = await prisma.refund.create({
      data: {
        paymentTransactionId: capturedTx.id,
        idempotencyKey: `ref-1-${runId}`,
        amountMinor: 100000,
        reason: 'Partial refund',
        status: 'PENDING',
      },
    });
    const refund2 = await prisma.refund.create({
      data: {
        paymentTransactionId: capturedTx.id,
        idempotencyKey: `ref-2-${runId}`,
        amountMinor: 50000,
        reason: 'Remainder refund',
        status: 'PROCESSED',
        processedAt: new Date(),
      },
    });
    expect(refund1.paymentTransactionId).toBe(capturedTx.id);
    expect(refund2.paymentTransactionId).toBe(capturedTx.id);

    // Duplicate providerRefundId rejected
    const rfndId = `rfnd_${runId}_unique`;
    await prisma.refund.update({
      where: { id: refund1.id },
      data: { providerRefundId: rfndId, status: 'PROCESSED', processedAt: new Date() },
    });
    await expect(
      prisma.refund.update({
        where: { id: refund2.id },
        data: { providerRefundId: rfndId },
      }),
    ).rejects.toThrow();

    // Captured PaymentTransaction remains CAPTURED even after refunds are processed
    const reloadedTx = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: capturedTx.id },
    });
    expect(reloadedTx.status).toBe('CAPTURED');

    // ON DELETE RESTRICT protects financial history across every link
    await expect(prisma.paymentTransaction.delete({ where: { id: capturedTx.id } })).rejects.toThrow();
    await expect(prisma.paymentAttempt.delete({ where: { id: order.id } })).rejects.toThrow();
    await expect(prisma.booking.delete({ where: { id: bookingBId } })).rejects.toThrow();
  });

  it('deduplicates PaymentWebhookEvent by providerEventId', async () => {
    const eventId = `evt_${runId}_001`;
    const payloadHash = crypto
      .createHash('sha256')
      .update('{"event":"payment.captured"}')
      .digest('hex');

    const created = await prisma.paymentWebhookEvent.create({
      data: {
        providerEventId: eventId,
        eventType: 'payment.captured',
        payloadHash,
        status: 'PROCESSED',
        processedAt: new Date(),
      },
    });
    expect(created.status).toBe('PROCESSED');

    await expect(
      prisma.paymentWebhookEvent.create({
        data: {
          providerEventId: eventId,
          eventType: 'payment.captured',
          payloadHash,
          status: 'IGNORED',
        },
      }),
    ).rejects.toThrow();
  });
});
