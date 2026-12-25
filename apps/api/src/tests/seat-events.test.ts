import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';
import {
  acquireSeatHold,
  releasePendingHold,
} from '../modules/bookings/bookings.service.js';
import { runHoldExpiryBatch } from '../modules/bookings/hold-expiry-worker.service.js';
import { verifyCheckoutPayment } from '../modules/payments/payment-verification.service.js';
import {
  createRazorpayClient,
  type RazorpayClient,
  type RazorpayPayment,
} from '../modules/payments/razorpay.client.js';
import { handleRazorpayWebhook } from '../modules/payments/razorpay-webhook.service.js';
import {
  SEATS_UPDATED_EVENT,
  type SeatsUpdatedPayload,
} from '../modules/realtime/realtime.schema.js';
import { createRealtimeServer } from '../modules/realtime/realtime.server.js';
import {
  createRedisSeatEventPublisher,
  type SeatEventPublisher,
} from '../modules/realtime/seat-events.publisher.js';

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const REAL_REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
const REQUIRE_REDIS = process.env.REQUIRE_REDIS === 'true';
const TEST_KEY_SECRET = 'test_key_secret_for_seat_events_1234';
const TEST_WEBHOOK_SECRET = 'test_webhook_secret_for_seat_events_1234';

let organizerId = '';
let customerId = '';
let otherCustomerId = '';
let venueId = '';
let eventId = '';
let showtimeId = '';
let seatIds: string[] = [];

function makeKey(label: string): string {
  return `m4-se-${label}-${runId}-${crypto.randomUUID()}`;
}

function signCheckout(orderId: string, paymentId: string): string {
  return crypto
    .createHmac('sha256', TEST_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
}

function signWebhook(rawBody: Buffer): string {
  return crypto
    .createHmac('sha256', TEST_WEBHOOK_SECRET)
    .update(rawBody)
    .digest('hex');
}

function makeFakePayment(overrides: Partial<RazorpayPayment>): RazorpayPayment {
  return {
    id: overrides.id ?? `pay_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
    entity: 'payment',
    order_id: overrides.order_id ?? 'order_placeholder',
    amount: overrides.amount ?? 120000,
    currency: overrides.currency ?? 'INR',
    status: overrides.status ?? 'captured',
    captured: overrides.captured ?? true,
    error_code: overrides.error_code ?? null,
    error_description: overrides.error_description ?? null,
    created_at: overrides.created_at ?? Math.floor(Date.now() / 1000),
  };
}

function makeStubClient(payment: RazorpayPayment): RazorpayClient {
  const real = createRazorpayClient({ keyId: 'rzp_test_stub', keySecret: TEST_KEY_SECRET });
  return {
    ...real,
    fetchPayment: vi.fn(async () => payment),
  };
}

function makeRecordingPublisher(onPublish?: (showtimeId: string) => Promise<void> | void) {
  const calls: string[] = [];
  const publisher: SeatEventPublisher = {
    async publishSeatsUpdated(id: string) {
      calls.push(id);
      await onPublish?.(id);
    },
  };
  return { publisher, calls };
}

async function seedOrderAttempt(bookingId: string, amountMinor: number, orderId: string) {
  return prisma.paymentAttempt.create({
    data: {
      bookingId,
      provider: 'RAZORPAY',
      idempotencyKey: makeKey('po'),
      providerOrderId: orderId,
      amountMinor,
      currencyCode: 'INR',
      status: 'ORDER_CREATED',
    },
  });
}

const activeClients: ClientSocket[] = [];
const activeCleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (activeClients.length > 0) {
    const c = activeClients.pop()!;
    if (c.connected) c.disconnect();
  }
  while (activeCleanups.length > 0) {
    const fn = activeCleanups.pop()!;
    await fn();
  }
});

beforeAll(async () => {
  const passwordHash = await hashPassword('SeatEvents!12345');

  const organizer = await prisma.user.create({
    data: {
      name: 'Seat Events Org',
      email: `m4-se-org-${runId}@stagecraft.local`,
      passwordHash,
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const customer = await prisma.user.create({
    data: {
      name: 'Seat Events Customer',
      email: `m4-se-c1-${runId}@stagecraft.local`,
      passwordHash,
      role: 'CUSTOMER',
    },
  });
  customerId = customer.id;

  const otherCustomer = await prisma.user.create({
    data: {
      name: 'Seat Events Customer 2',
      email: `m4-se-c2-${runId}@stagecraft.local`,
      passwordHash,
      role: 'CUSTOMER',
    },
  });
  otherCustomerId = otherCustomer.id;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Seat Events Hall ${runId}`,
      city: 'Bengaluru',
      address: '12 MG Road, Bengaluru',
    },
  });
  venueId = venue.id;

  const seats = await Promise.all(
    Array.from({ length: 12 }, (_, idx) =>
      prisma.seat.create({
        data: {
          venueId,
          section: 'Main',
          rowLabel: 'A',
          seatNumber: String(idx + 1),
          x: 100 + idx * 40,
          y: 120,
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
      slug: `seat-events-${runId}`,
      title: 'Seat Events Test Show',
      category: 'Theatre',
      description: 'Post-commit seat invalidation broadcasting tests.',
      status: 'PUBLISHED',
    },
  });
  eventId = event.id;

  const showtime = await prisma.showtime.create({
    data: {
      eventId,
      startsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });
  showtimeId = showtime.id;

  await prisma.showSeat.createMany({
    data: seatIds.map((seatId) => ({
      showtimeId,
      seatId,
      priceMinor: 120000,
      currencyCode: 'INR',
      status: 'AVAILABLE',
    })),
  });
});

afterAll(async () => {
  await prisma.paymentTransaction.deleteMany({
    where: { paymentAttempt: { booking: { showtimeId } } },
  });
  await prisma.paymentAttempt.deleteMany({ where: { booking: { showtimeId } } });
  await prisma.paymentWebhookEvent.deleteMany({
    where: { providerEventId: { contains: runId } },
  });
  await prisma.bookingItem.deleteMany({ where: { booking: { showtimeId } } });
  await prisma.showSeat.deleteMany({ where: { showtimeId } });
  await prisma.booking.deleteMany({ where: { showtimeId } });
  await prisma.showtime.deleteMany({ where: { id: showtimeId } });
  await prisma.event.deleteMany({ where: { id: eventId } });
  await prisma.seat.deleteMany({ where: { venueId } });
  await prisma.venue.deleteMany({ where: { id: venueId } });
  await prisma.idempotencyKey.deleteMany({
    where: { userId: { in: [customerId, otherCustomerId, organizerId] } },
  });
  await prisma.user.deleteMany({
    where: { id: { in: [customerId, otherCustomerId, organizerId] } },
  });
  await disconnectPrisma();
});

describe('M4 Step 4A2B — Post-commit Seat Update Broadcasting', () => {
  it('1 & 2: emits seats:updated after commit for a new hold, and emits nothing for replay or rejected holds', async () => {
    let dbVisibleDuringPublish = false;
    const { publisher, calls } = makeRecordingPublisher(async (emittedShowtimeId) => {
      // A separate DB read inside the publisher callback sees the seat ONLY after commit.
      const heldSeat = await prisma.showSeat.findFirst({
        where: { showtimeId: emittedShowtimeId, seatId: seatIds[0] },
      });
      dbVisibleDuringPublish = heldSeat?.status === 'HELD';
    });

    const holdKey = makeKey('hold-1');
    const created = await acquireSeatHold({
      userId: customerId,
      showId: showtimeId,
      seatIds: [seatIds[0]],
      idempotencyKey: holdKey,
      seatEventPublisher: publisher,
    });
    expect(created.status).toBe(201);
    expect(calls).toEqual([showtimeId]);
    expect(dbVisibleDuringPublish).toBe(true);

    // Idempotent replay MUST NOT emit again.
    const replay = await acquireSeatHold({
      userId: customerId,
      showId: showtimeId,
      seatIds: [seatIds[0]],
      idempotencyKey: holdKey,
      seatEventPublisher: publisher,
    });
    expect(replay.status).toBe(201);
    expect(calls).toHaveLength(1);

    // Rejected hold (seat already held) MUST NOT emit.
    const rejected = await acquireSeatHold({
      userId: otherCustomerId,
      showId: showtimeId,
      seatIds: [seatIds[0]],
      idempotencyKey: makeKey('hold-reject'),
      seatEventPublisher: publisher,
    });
    expect(rejected.status).toBe(409);
    expect(calls).toHaveLength(1);
  });

  it('3: emits seats:updated after commit for manual hold release, and not on repeat release', async () => {
    const hold = await acquireSeatHold({
      userId: customerId,
      showId: showtimeId,
      seatIds: [seatIds[1]],
      idempotencyKey: makeKey('rel-hold'),
    });
    const bookingId = (hold.body as { booking: { id: string } }).booking.id;

    let observedStatus: string | undefined;
    let observedSeatStatus: string | undefined;
    const { publisher, calls } = makeRecordingPublisher(async () => {
      const b = await prisma.booking.findUnique({ where: { id: bookingId } });
      const s = await prisma.showSeat.findFirst({ where: { showtimeId, seatId: seatIds[1] } });
      observedStatus = b?.status;
      observedSeatStatus = s?.status;
    });

    const released = await releasePendingHold({
      userId: customerId,
      bookingId,
      seatEventPublisher: publisher,
    });
    expect(released.status).toBe(200);
    expect(calls).toEqual([showtimeId]);
    expect(observedStatus).toBe('CANCELLED');
    expect(observedSeatStatus).toBe('AVAILABLE');

    // Repeat release is a no-op and MUST NOT emit.
    const repeat = await releasePendingHold({
      userId: customerId,
      bookingId,
      seatEventPublisher: publisher,
    });
    expect(repeat.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it('4: payment verification emits only when booking transitions to CONFIRMED after commit', async () => {
    const hold = await acquireSeatHold({
      userId: customerId,
      showId: showtimeId,
      seatIds: [seatIds[2]],
      idempotencyKey: makeKey('pv-hold'),
    });
    const booking = (hold.body as { booking: { id: string; totalMinor: number } }).booking;
    const orderId = `order_pv_${runId}`;
    await seedOrderAttempt(booking.id, booking.totalMinor, orderId);

    const { publisher, calls } = makeRecordingPublisher(async () => {
      const b = await prisma.booking.findUnique({ where: { id: booking.id } });
      const s = await prisma.showSeat.findFirst({ where: { showtimeId, seatId: seatIds[2] } });
      expect(b?.status).toBe('CONFIRMED');
      expect(s?.status).toBe('BOOKED');
    });

    // AUTHORIZED payment does NOT confirm -> MUST NOT emit.
    const authPay = makeFakePayment({
      id: `pay_auth_${runId}`,
      order_id: orderId,
      amount: booking.totalMinor,
      status: 'authorized',
      captured: false,
    });
    const authRes = await verifyCheckoutPayment({
      userId: customerId,
      bookingId: booking.id,
      razorpayOrderId: orderId,
      razorpayPaymentId: authPay.id,
      razorpaySignature: signCheckout(orderId, authPay.id),
      client: makeStubClient(authPay),
      keySecret: TEST_KEY_SECRET,
      seatEventPublisher: publisher,
    });
    expect(authRes.body.outcome).toBe('PAYMENT_PENDING_CAPTURE');
    expect(calls).toHaveLength(0);

    // CAPTURED payment confirms -> MUST emit AFTER commit.
    const capPay = makeFakePayment({
      id: authPay.id,
      order_id: orderId,
      amount: booking.totalMinor,
      status: 'captured',
      captured: true,
    });
    const capRes = await verifyCheckoutPayment({
      userId: customerId,
      bookingId: booking.id,
      razorpayOrderId: orderId,
      razorpayPaymentId: capPay.id,
      razorpaySignature: signCheckout(orderId, capPay.id),
      client: makeStubClient(capPay),
      keySecret: TEST_KEY_SECRET,
      seatEventPublisher: publisher,
    });
    expect(capRes.body.outcome).toBe('CONFIRMED');
    expect(calls).toEqual([showtimeId]);

    // Repeat verification (ALREADY_CONFIRMED) MUST NOT emit again.
    const replayRes = await verifyCheckoutPayment({
      userId: customerId,
      bookingId: booking.id,
      razorpayOrderId: orderId,
      razorpayPaymentId: capPay.id,
      razorpaySignature: signCheckout(orderId, capPay.id),
      client: makeStubClient(capPay),
      keySecret: TEST_KEY_SECRET,
      seatEventPublisher: publisher,
    });
    expect(replayRes.body.outcome).toBe('ALREADY_CONFIRMED');
    expect(calls).toHaveLength(1);
  });

  it('5 & 6: webhook confirmation emits only after the outer transaction commits, and duplicate webhook emits nothing', async () => {
    const hold = await acquireSeatHold({
      userId: customerId,
      showId: showtimeId,
      seatIds: [seatIds[3]],
      idempotencyKey: makeKey('wh-hold'),
    });
    const booking = (hold.body as { booking: { id: string; totalMinor: number } }).booking;
    const orderId = `order_wh_${runId}`;
    const paymentId = `pay_wh_${runId}`;
    const eventIdHeader = `evt_wh_${runId}`;
    await seedOrderAttempt(booking.id, booking.totalMinor, orderId);

    const rawBody = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: paymentId,
              order_id: orderId,
              amount: booking.totalMinor,
              currency: 'INR',
            },
          },
        },
      }),
    );

    const stubPayment = makeFakePayment({
      id: paymentId,
      order_id: orderId,
      amount: booking.totalMinor,
      status: 'captured',
      captured: true,
    });

    let webhookEventCommitted = false;
    let bookingCommitted = false;
    const { publisher, calls } = makeRecordingPublisher(async () => {
      // Both outer webhook event claim AND booking confirmation MUST already be committed.
      const evt = await prisma.paymentWebhookEvent.findUnique({
        where: { providerEventId: eventIdHeader },
      });
      const b = await prisma.booking.findUnique({ where: { id: booking.id } });
      webhookEventCommitted = evt?.status === 'PROCESSED';
      bookingCommitted = b?.status === 'CONFIRMED';
    });

    const first = await handleRazorpayWebhook({
      rawBody,
      signatureHeader: signWebhook(rawBody),
      eventIdHeader,
      client: makeStubClient(stubPayment),
      webhookSecret: TEST_WEBHOOK_SECRET,
      seatEventPublisher: publisher,
    });
    expect(first.body.outcome).toBe('PROCESSED');
    expect(first.body.paymentOutcome).toBe('CONFIRMED');
    expect(calls).toEqual([showtimeId]);
    expect(webhookEventCommitted).toBe(true);
    expect(bookingCommitted).toBe(true);

    // Duplicate webhook MUST NOT emit again.
    const dup = await handleRazorpayWebhook({
      rawBody,
      signatureHeader: signWebhook(rawBody),
      eventIdHeader,
      client: makeStubClient(stubPayment),
      webhookSecret: TEST_WEBHOOK_SECRET,
      seatEventPublisher: publisher,
    });
    expect(dup.body.outcome).toBe('DUPLICATE_EVENT');
    expect(calls).toHaveLength(1);
  });

  it('7: expiry worker emits only when seats were actually released, after commit', async () => {
    // Case A: expired booking with still-owned seat -> releases 1 seat -> emits.
    const holdA = await acquireSeatHold({
      userId: customerId,
      showId: showtimeId,
      seatIds: [seatIds[4]],
      idempotencyKey: makeKey('exp-a'),
    });
    const bookingAId = (holdA.body as { booking: { id: string } }).booking.id;
    await prisma.$executeRaw`
      UPDATE bookings SET expires_at = '2008-01-01T00:00:00.000Z'::timestamptz WHERE id = ${bookingAId}::uuid
    `;
    await prisma.$executeRaw`
      UPDATE show_seats SET hold_expires_at = '2008-01-01T00:00:00.000Z'::timestamptz WHERE current_booking_id = ${bookingAId}::uuid
    `;

    // Case B: expired booking whose seat was already reclaimed by another customer -> 0 released -> MUST NOT emit.
    const holdB = await acquireSeatHold({
      userId: customerId,
      showId: showtimeId,
      seatIds: [seatIds[5]],
      idempotencyKey: makeKey('exp-b'),
    });
    const bookingBId = (holdB.body as { booking: { id: string } }).booking.id;
    await prisma.$executeRaw`
      UPDATE bookings SET expires_at = '2008-01-02T00:00:00.000Z'::timestamptz WHERE id = ${bookingBId}::uuid
    `;
    await prisma.$executeRaw`
      UPDATE show_seats SET hold_expires_at = '2008-01-02T00:00:00.000Z'::timestamptz WHERE current_booking_id = ${bookingBId}::uuid
    `;
    await acquireSeatHold({
      userId: otherCustomerId,
      showId: showtimeId,
      seatIds: [seatIds[5]],
      idempotencyKey: makeKey('exp-b-reclaim'),
    });

    const observedDuringPublish: Array<{ status: string | undefined; seatStatus: string | undefined }> = [];
    const { publisher, calls } = makeRecordingPublisher(async () => {
      const b = await prisma.booking.findUnique({ where: { id: bookingAId } });
      const s = await prisma.showSeat.findFirst({ where: { showtimeId, seatId: seatIds[4] } });
      observedDuringPublish.push({ status: b?.status, seatStatus: s?.status });
    });

    const summary = await runHoldExpiryBatch({
      batchSize: 2,
      seatEventPublisher: publisher,
    });
    expect(summary).toEqual({
      scanned: 2,
      expired: 2,
      releasedSeats: 1,
      skipped: 0,
      failed: 0,
    });
    // Exactly ONE emit (for holdA), NOT for holdB (0 seats released).
    expect(calls).toEqual([showtimeId]);
    expect(observedDuringPublish).toEqual([{ status: 'EXPIRED', seatStatus: 'AVAILABLE' }]);
  });

  it('8: publisher failure never undoes committed DB changes or stops expiry processing', async () => {
    const failingPublisher: SeatEventPublisher = {
      async publishSeatsUpdated() {
        throw new Error('Redis connection lost');
      },
    };

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Hold still commits despite failing publisher.
      const hold = await acquireSeatHold({
        userId: customerId,
        showId: showtimeId,
        seatIds: [seatIds[6]],
        idempotencyKey: makeKey('fail-hold'),
        seatEventPublisher: failingPublisher,
      });
      expect(hold.status).toBe(201);
      const bookingId = (hold.body as { booking: { id: string } }).booking.id;
      const heldBooking = await prisma.booking.findUnique({ where: { id: bookingId } });
      expect(heldBooking?.status).toBe('PENDING_HOLD');

      // Expiry still commits and succeeds despite failing publisher.
      await prisma.$executeRaw`
        UPDATE bookings SET expires_at = '2008-01-03T00:00:00.000Z'::timestamptz WHERE id = ${bookingId}::uuid
      `;
      await prisma.$executeRaw`
        UPDATE show_seats SET hold_expires_at = '2008-01-03T00:00:00.000Z'::timestamptz WHERE current_booking_id = ${bookingId}::uuid
      `;

      const summary = await runHoldExpiryBatch({
        batchSize: 1,
        seatEventPublisher: failingPublisher,
      });
      expect(summary).toEqual({
        scanned: 1,
        expired: 1,
        releasedSeats: 1,
        skipped: 0,
        failed: 0,
      });
      const expiredBooking = await prisma.booking.findUnique({ where: { id: bookingId } });
      expect(expiredBooking?.status).toBe('EXPIRED');
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('9: standalone worker Redis emitter delivers seats:updated to a Socket.IO client via real Redis', async (ctx) => {
    const httpServer = http.createServer();
    const realtime = createRealtimeServer(httpServer, {
      corsOrigin: 'http://localhost:5173',
      redisUrl: REAL_REDIS_URL,
      redisConnectTimeoutMs: 1_000,
    });
    const mode = await realtime.connectRedis();

    const workerPublisher = createRedisSeatEventPublisher({
      redisUrl: REAL_REDIS_URL,
      connectTimeoutMs: 1_000,
    });
    const emitterConnected = await workerPublisher.connect();

    activeCleanups.push(async () => {
      await workerPublisher.close();
      await realtime.close();
      await new Promise<void>((resolve) => {
        if (!httpServer.listening) {
          resolve();
          return;
        }
        httpServer.close(() => resolve());
      });
    });

    if (mode !== 'redis' || !emitterConnected) {
      if (REQUIRE_REDIS) {
        throw new Error(
          `Redis is required for emitter integration test (adapterMode=${mode}, emitterConnected=${emitterConnected}).`,
        );
      }
      ctx.skip();
      return;
    }

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const port = (httpServer.address() as AddressInfo).port;
    const client = createClient(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      reconnection: false,
      timeout: 3_000,
    });
    activeClients.push(client);

    await new Promise<void>((resolve, reject) => {
      client.once('connect', () => resolve());
      client.once('connect_error', reject);
    });

    const joinAck = await new Promise<{ ok: boolean; room?: string }>((resolve) => {
      client.emit('show:join', { showtimeId }, resolve);
    });
    expect(joinAck).toEqual({ ok: true, room: `show:${showtimeId}` });

    await new Promise((r) => setTimeout(r, 100));

    const received = new Promise<SeatsUpdatedPayload>((resolve) => {
      client.once(SEATS_UPDATED_EVENT, resolve);
    });

    // Standalone worker emits via @socket.io/redis-emitter (no shared Socket.IO instance!).
    await workerPublisher.publishSeatsUpdated(showtimeId);

    await expect(received).resolves.toEqual({ showtimeId });
  });
});
