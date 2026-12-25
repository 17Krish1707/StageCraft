import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';
import {
  expireBookingHold,
  runHoldExpiryBatch,
} from '../modules/bookings/hold-expiry-worker.service.js';

const app = createApp({
  rateLimitPolicies: {
    authIp: { limit: 1000, windowMs: 60_000 },
    holdIp: { limit: 1000, windowMs: 60_000 },
    holdUser: { limit: 1000, windowMs: 60_000 },
  },
});
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let organizerId = '';
let customerAId = '';
let customerAToken = '';
let customerBId = '';
let customerBToken = '';
let venueId = '';
let eventId = '';
let showtimeId = '';
let seatIds: string[] = [];

function makeKey(label: string): string {
  return `m4-hew-${label}-${runId}-${crypto.randomUUID()}`;
}

async function createHold(token: string, targetSeatIds: string[]) {
  const res = await request(app)
    .post(`/api/shows/${showtimeId}/holds`)
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', makeKey('hold'))
    .send({ seatIds: targetSeatIds });
  expect(res.status).toBe(201);
  return res.body.booking as { id: string; expiresAt: string; totalMinor: number };
}

async function setBookingAndSeatsExpiry(bookingId: string, expiresAtIso: string) {
  await prisma.$executeRaw`
    UPDATE bookings
    SET expires_at = ${expiresAtIso}::timestamptz
    WHERE id = ${bookingId}::uuid
  `;
  await prisma.$executeRaw`
    UPDATE show_seats
    SET hold_expires_at = ${expiresAtIso}::timestamptz
    WHERE current_booking_id = ${bookingId}::uuid
  `;
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function waitForDbTimeAfter(targetIso: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await prisma.$queryRaw<Array<{ passed: boolean }>>`
      SELECT clock_timestamp() > ${targetIso}::timestamptz AS passed
    `;
    if (rows[0]?.passed) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for PostgreSQL clock_timestamp() > ${targetIso}`);
}

beforeAll(async () => {
  const orgHash = await hashPassword('HoldExpiryOrg!123');
  const organizer = await prisma.user.create({
    data: {
      name: 'Hold Expiry Organizer',
      email: `m4-hew-org-${runId}@stagecraft.local`,
      passwordHash: orgHash,
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const regA = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Hold Expiry Customer A',
      email: `m4-hew-a-${runId}@stagecraft.local`,
      password: 'CustAlphaPassword!123',
    });
  expect(regA.status).toBe(201);
  customerAId = regA.body.user.id as string;
  customerAToken = regA.body.accessToken as string;

  const regB = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Hold Expiry Customer B',
      email: `m4-hew-b-${runId}@stagecraft.local`,
      password: 'CustBetaPassword!123',
    });
  expect(regB.status).toBe(201);
  customerBId = regB.body.user.id as string;
  customerBToken = regB.body.accessToken as string;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Hold Expiry Hall ${runId}`,
      city: 'Bengaluru',
      address: '100 Residency Road, Bengaluru',
    },
  });
  venueId = venue.id;

  const seats = await Promise.all(
    Array.from({ length: 19 }, (_, idx) =>
      prisma.seat.create({
        data: {
          venueId,
          section: 'Main',
          rowLabel: idx < 8 ? 'A' : idx < 16 ? 'B' : 'C',
          seatNumber: String((idx % 8) + 1),
          x: 100 + (idx % 8) * 40,
          y: idx < 8 ? 140 : idx < 16 ? 190 : 240,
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
      slug: `hold-expiry-event-${runId}`,
      title: 'Hold Expiry Symphony',
      category: 'Classical & Jazz',
      description: 'Integration tests for PostgreSQL-backed hold expiry worker.',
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
      priceMinor: 150000,
      currencyCode: 'INR',
      status: 'AVAILABLE',
    })),
  });
});

afterAll(async () => {
  await prisma.bookingItem.deleteMany({ where: { booking: { showtimeId } } });
  await prisma.showSeat.deleteMany({ where: { showtimeId } });
  await prisma.booking.deleteMany({ where: { showtimeId } });
  await prisma.showtime.deleteMany({ where: { id: showtimeId } });
  await prisma.event.deleteMany({ where: { id: eventId } });
  await prisma.seat.deleteMany({ where: { venueId } });
  await prisma.venue.deleteMany({ where: { id: venueId } });
  await prisma.idempotencyKey.deleteMany({
    where: { userId: { in: [customerAId, customerBId, organizerId].filter(Boolean) } },
  });
  await prisma.refreshSession.deleteMany({
    where: { userId: { in: [customerAId, customerBId, organizerId].filter(Boolean) } },
  });
  await prisma.user.deleteMany({
    where: { id: { in: [customerAId, customerBId, organizerId].filter(Boolean) } },
  });
  await disconnectPrisma();
});

describe('M4 Step 4A1 — PostgreSQL Hold Expiry Worker', () => {
  it('1 & 5: expires a stale PENDING_HOLD booking, releases still-owned seats, and preserves historical booking_items', async () => {
    const hold = await createHold(customerAToken, [seatIds[0], seatIds[1]]);
    const seatsBefore = await prisma.showSeat.findMany({
      where: { showtimeId, seatId: { in: [seatIds[0], seatIds[1]] } },
      select: { id: true, version: true },
    });

    await setBookingAndSeatsExpiry(hold.id, '2016-01-01T00:00:00.000Z');

    const result = await expireBookingHold(hold.id);
    expect(result).toEqual({ outcome: 'expired', releasedSeats: 2, showtimeId });

    const bookingAfter = await prisma.booking.findUnique({ where: { id: hold.id } });
    expect(bookingAfter?.status).toBe('EXPIRED');

    const seatsAfter = await prisma.showSeat.findMany({
      where: { id: { in: seatsBefore.map((s) => s.id) } },
      select: { id: true, status: true, currentBookingId: true, holdExpiresAt: true, version: true },
    });
    for (const seat of seatsAfter) {
      const prev = seatsBefore.find((s) => s.id === seat.id)!;
      expect(seat.status).toBe('AVAILABLE');
      expect(seat.currentBookingId).toBeNull();
      expect(seat.holdExpiresAt).toBeNull();
      expect(seat.version).toBe(prev.version + 1);
    }

    // Historical booking_items must remain intact
    const itemsAfter = await prisma.bookingItem.findMany({ where: { bookingId: hold.id } });
    expect(itemsAfter).toHaveLength(2);
  });

  it('2: leaves a future active hold unchanged', async () => {
    const hold = await createHold(customerAToken, [seatIds[2]]);
    const result = await expireBookingHold(hold.id);
    expect(result).toEqual({ outcome: 'skipped', releasedSeats: 0 });

    const bookingAfter = await prisma.booking.findUnique({ where: { id: hold.id } });
    expect(bookingAfter?.status).toBe('PENDING_HOLD');

    const seatAfter = await prisma.showSeat.findFirst({
      where: { showtimeId, seatId: seatIds[2] },
    });
    expect(seatAfter?.status).toBe('HELD');
    expect(seatAfter?.currentBookingId).toBe(hold.id);
  });

  it('3: never modifies a CONFIRMED booking even if expires_at is in the past', async () => {
    const hold = await createHold(customerAToken, [seatIds[3]]);
    await prisma.$executeRaw`
      UPDATE bookings
      SET status = 'CONFIRMED'::"BookingStatus",
          confirmed_at = clock_timestamp(),
          expires_at = '2016-01-01T00:00:00.000Z'::timestamptz
      WHERE id = ${hold.id}::uuid
    `;
    await prisma.$executeRaw`
      UPDATE show_seats
      SET status = 'BOOKED'::"ShowSeatStatus",
          hold_expires_at = NULL
      WHERE current_booking_id = ${hold.id}::uuid
    `;

    const result = await expireBookingHold(hold.id);
    expect(result).toEqual({ outcome: 'skipped', releasedSeats: 0 });

    const bookingAfter = await prisma.booking.findUnique({ where: { id: hold.id } });
    expect(bookingAfter?.status).toBe('CONFIRMED');

    const seatAfter = await prisma.showSeat.findFirst({
      where: { showtimeId, seatId: seatIds[3] },
    });
    expect(seatAfter?.status).toBe('BOOKED');
    expect(seatAfter?.currentBookingId).toBe(hold.id);
  });

  it('4: never releases a seat reclaimed by Customer B when Customer A’s old booking expires', async () => {
    // Customer A holds seat 4 and seat 5; then A's hold expires.
    const holdA = await createHold(customerAToken, [seatIds[4], seatIds[5]]);
    await setBookingAndSeatsExpiry(holdA.id, '2016-01-02T00:00:00.000Z');

    // Customer B reclaims ONLY seat 4.
    const holdB = await createHold(customerBToken, [seatIds[4]]);

    const result = await expireBookingHold(holdA.id);
    expect(result).toEqual({ outcome: 'expired', releasedSeats: 1, showtimeId });

    // A's booking becomes EXPIRED, and its historical booking_items remain intact.
    const bookingAAfter = await prisma.booking.findUnique({ where: { id: holdA.id } });
    expect(bookingAAfter?.status).toBe('EXPIRED');
    const itemsA = await prisma.bookingItem.findMany({ where: { bookingId: holdA.id } });
    expect(itemsA).toHaveLength(2);

    // Seat 4 MUST still belong to Customer B.
    const seat4 = await prisma.showSeat.findFirst({ where: { showtimeId, seatId: seatIds[4] } });
    expect(seat4?.status).toBe('HELD');
    expect(seat4?.currentBookingId).toBe(holdB.id);

    // Seat 5 (still owned by A and expired) MUST be released.
    const seat5 = await prisma.showSeat.findFirst({ where: { showtimeId, seatId: seatIds[5] } });
    expect(seat5?.status).toBe('AVAILABLE');
    expect(seat5?.currentBookingId).toBeNull();
    expect(seat5?.holdExpiresAt).toBeNull();

    // Customer B's booking remains active.
    const bookingBAfter = await prisma.booking.findUnique({ where: { id: holdB.id } });
    expect(bookingBAfter?.status).toBe('PENDING_HOLD');
  });

  it('6: skips a booking row locked by another transaction (FOR UPDATE SKIP LOCKED) and expires it once unlocked', async () => {
    const lockedBooking = await createHold(customerAToken, [seatIds[6]]);
    const unlockedBooking = await createHold(customerAToken, [seatIds[7]]);

    // Use dates strictly older than any unrelated test row so batchSize=2 selects exactly these two.
    await setBookingAndSeatsExpiry(lockedBooking.id, '2009-01-01T00:00:00.000Z');
    await setBookingAndSeatsExpiry(unlockedBooking.id, '2009-01-02T00:00:00.000Z');

    const lockAcquired = createDeferred();
    const releaseLock = createDeferred();

    // Separate PostgreSQL transaction holds a FOR UPDATE lock on lockedBooking.
    const externalHolder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT id
          FROM bookings
          WHERE id = ${lockedBooking.id}::uuid
          FOR UPDATE
        `;
        lockAcquired.resolve();
        await releaseLock.promise;
      },
      { timeout: 10_000 },
    );

    await lockAcquired.promise;

    // While lockedBooking is locked, the worker MUST skip it immediately and expire unlockedBooking.
    const batch1 = await runHoldExpiryBatch({ batchSize: 2 });
    expect(batch1).toEqual({
      scanned: 2,
      expired: 1,
      releasedSeats: 1,
      skipped: 1,
      failed: 0,
    });

    const lockedBookingMid = await prisma.booking.findUnique({ where: { id: lockedBooking.id } });
    expect(lockedBookingMid?.status).toBe('PENDING_HOLD');
    const lockedSeatMid = await prisma.showSeat.findFirst({
      where: { showtimeId, seatId: seatIds[6] },
    });
    expect(lockedSeatMid?.status).toBe('HELD');
    expect(lockedSeatMid?.currentBookingId).toBe(lockedBooking.id);

    const unlockedBookingMid = await prisma.booking.findUnique({ where: { id: unlockedBooking.id } });
    expect(unlockedBookingMid?.status).toBe('EXPIRED');
    const unlockedSeatMid = await prisma.showSeat.findFirst({
      where: { showtimeId, seatId: seatIds[7] },
    });
    expect(unlockedSeatMid?.status).toBe('AVAILABLE');
    expect(unlockedSeatMid?.currentBookingId).toBeNull();
    expect(unlockedSeatMid?.holdExpiresAt).toBeNull();

    // Release the external booking lock and verify the next batch expires lockedBooking.
    releaseLock.resolve();
    await externalHolder;

    const batch2 = await runHoldExpiryBatch({ batchSize: 2 });
    expect(batch2.expired).toBeGreaterThanOrEqual(1);
    expect(batch2.failed).toBe(0);

    const lockedBookingAfter = await prisma.booking.findUnique({ where: { id: lockedBooking.id } });
    expect(lockedBookingAfter?.status).toBe('EXPIRED');
    const lockedSeatAfter = await prisma.showSeat.findFirst({
      where: { showtimeId, seatId: seatIds[6] },
    });
    expect(lockedSeatAfter?.status).toBe('AVAILABLE');
    expect(lockedSeatAfter?.currentBookingId).toBeNull();
    expect(lockedSeatAfter?.holdExpiresAt).toBeNull();
    const lockedItemsAfter = await prisma.bookingItem.findMany({
      where: { bookingId: lockedBooking.id },
    });
    expect(lockedItemsAfter).toHaveLength(1);
  });

  it('7: respects batchSize deterministically', async () => {
    const b1 = await createHold(customerAToken, [seatIds[10]]);
    const b2 = await createHold(customerAToken, [seatIds[11]]);
    const b3 = await createHold(customerAToken, [seatIds[12]]);

    // Use dates earlier than any unrelated test row so deterministic ordering picks them first.
    await setBookingAndSeatsExpiry(b1.id, '2010-01-01T00:00:00.000Z');
    await setBookingAndSeatsExpiry(b2.id, '2010-01-02T00:00:00.000Z');
    await setBookingAndSeatsExpiry(b3.id, '2010-01-03T00:00:00.000Z');

    const batch1 = await runHoldExpiryBatch({ batchSize: 2 });
    expect(batch1).toEqual({
      scanned: 2,
      expired: 2,
      releasedSeats: 2,
      skipped: 0,
      failed: 0,
    });

    const statusAfterBatch1 = await prisma.booking.findMany({
      where: { id: { in: [b1.id, b2.id, b3.id] } },
      select: { id: true, status: true },
    });
    expect(statusAfterBatch1.find((b) => b.id === b1.id)?.status).toBe('EXPIRED');
    expect(statusAfterBatch1.find((b) => b.id === b2.id)?.status).toBe('EXPIRED');
    expect(statusAfterBatch1.find((b) => b.id === b3.id)?.status).toBe('PENDING_HOLD');

    const batch2 = await runHoldExpiryBatch({ batchSize: 2 });
    expect(batch2.failed).toBe(0);

    const b3After = await prisma.booking.findUnique({ where: { id: b3.id } });
    expect(b3After?.status).toBe('EXPIRED');
  });

  it('8: waits on a locked seat, then reads fresh clock_timestamp() after lock acquisition to release the expired seat', async () => {
    const hold = await createHold(customerAToken, [seatIds[13]]);

    // Booking is already expired, while the seat's hold_expires_at is slightly in the future.
    const seatRow = await prisma.showSeat.findFirstOrThrow({
      where: { showtimeId, seatId: seatIds[13] },
      select: { id: true },
    });
    const futureRows = await prisma.$queryRaw<Array<{ seat_expiry: Date }>>`
      SELECT clock_timestamp() + INTERVAL '500 milliseconds' AS seat_expiry
    `;
    const seatExpiryIso = futureRows[0].seat_expiry.toISOString();

    await prisma.$executeRaw`
      UPDATE bookings
      SET expires_at = clock_timestamp() - INTERVAL '1 second'
      WHERE id = ${hold.id}::uuid
    `;
    await prisma.$executeRaw`
      UPDATE show_seats
      SET hold_expires_at = ${seatExpiryIso}::timestamptz
      WHERE id = ${seatRow.id}::uuid
    `;

    const seatLockAcquired = createDeferred();
    const releaseSeatLock = createDeferred();
    const workerLockedBooking = createDeferred();

    // External transaction holds the show_seats row lock until after hold_expires_at passes.
    const seatLocker = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT id
          FROM show_seats
          WHERE id = ${seatRow.id}::uuid
          FOR UPDATE
        `;
        seatLockAcquired.resolve();
        await releaseSeatLock.promise;
      },
      { timeout: 10_000 },
    );

    await seatLockAcquired.promise;

    // Start the worker: it acquires the booking lock, then blocks waiting on the seat lock.
    const workerPromise = expireBookingHold(hold.id, {
      afterBookingLock: async () => {
        workerLockedBooking.resolve();
      },
    });

    await workerLockedBooking.promise;

    // Keep the external seat lock held until PostgreSQL's clock_timestamp() passes hold_expires_at.
    await waitForDbTimeAfter(seatExpiryIso);

    // Release the seat lock; the worker acquires it, runs SELECT clock_timestamp(), and releases the seat.
    releaseSeatLock.resolve();
    await seatLocker;

    const result = await workerPromise;
    expect(result).toEqual({ outcome: 'expired', releasedSeats: 1, showtimeId });

    const bookingAfter = await prisma.booking.findUnique({ where: { id: hold.id } });
    expect(bookingAfter?.status).toBe('EXPIRED');

    const seatAfter = await prisma.showSeat.findUnique({ where: { id: seatRow.id } });
    expect(seatAfter?.status).toBe('AVAILABLE');
    expect(seatAfter?.currentBookingId).toBeNull();
    expect(seatAfter?.holdExpiresAt).toBeNull();

    const itemsAfter = await prisma.bookingItem.findMany({ where: { bookingId: hold.id } });
    expect(itemsAfter).toHaveLength(1);
  });

  it('9: rolls back both booking and seat updates when the transaction fails', async () => {
    const hold = await createHold(customerAToken, [seatIds[14], seatIds[15]]);
    await setBookingAndSeatsExpiry(hold.id, '2016-01-05T00:00:00.000Z');

    await expect(
      expireBookingHold(hold.id, {
        beforeCommit: async () => {
          throw new Error('Injected failure before commit');
        },
      }),
    ).rejects.toThrow('Injected failure before commit');

    // Verify full rollback in PostgreSQL
    const bookingAfterFailure = await prisma.booking.findUnique({ where: { id: hold.id } });
    expect(bookingAfterFailure?.status).toBe('PENDING_HOLD');

    const seatsAfterFailure = await prisma.showSeat.findMany({
      where: { showtimeId, seatId: { in: [seatIds[14], seatIds[15]] } },
      select: { status: true, currentBookingId: true, holdExpiresAt: true },
    });
    expect(seatsAfterFailure).toHaveLength(2);
    for (const s of seatsAfterFailure) {
      expect(s.status).toBe('HELD');
      expect(s.currentBookingId).toBe(hold.id);
      expect(s.holdExpiresAt).not.toBeNull();
    }

    // Retry succeeds cleanly after the transient error
    const retryResult = await expireBookingHold(hold.id);
    expect(retryResult).toEqual({ outcome: 'expired', releasedSeats: 2, showtimeId });
    const bookingAfterRetry = await prisma.booking.findUnique({ where: { id: hold.id } });
    expect(bookingAfterRetry?.status).toBe('EXPIRED');
  });

  it('10: skips expiring a booking while any still-owned HELD seat has a future hold_expires_at, then expires once passed without touching reclaimed seats', async () => {
    const holdA = await createHold(customerAToken, [seatIds[16], seatIds[17], seatIds[18]]);

    // Expire booking A and seats 16 & 18 so Customer B can reclaim seat 18.
    await setBookingAndSeatsExpiry(holdA.id, '2016-01-06T00:00:00.000Z');
    const holdB = await createHold(customerBToken, [seatIds[18]]);

    // Give seat 17 a future hold_expires_at while booking A and seat 16 are already expired.
    const seat17Row = await prisma.showSeat.findFirstOrThrow({
      where: { showtimeId, seatId: seatIds[17] },
      select: { id: true },
    });
    const futureRows = await prisma.$queryRaw<Array<{ seat_expiry: Date }>>`
      SELECT clock_timestamp() + INTERVAL '10 seconds' AS seat_expiry
    `;
    const seat17ExpiryIso = futureRows[0].seat_expiry.toISOString();
    await prisma.$executeRaw`
      UPDATE show_seats
      SET hold_expires_at = ${seat17ExpiryIso}::timestamptz
      WHERE id = ${seat17Row.id}::uuid
    `;

    // First attempt MUST skip: neither booking A nor any of its seats may be modified.
    const firstResult = await expireBookingHold(holdA.id);
    expect(firstResult).toEqual({ outcome: 'skipped', releasedSeats: 0 });

    const bookingAMid = await prisma.booking.findUnique({ where: { id: holdA.id } });
    expect(bookingAMid?.status).toBe('PENDING_HOLD');

    const seat16Mid = await prisma.showSeat.findFirst({ where: { showtimeId, seatId: seatIds[16] } });
    expect(seat16Mid?.status).toBe('HELD');
    expect(seat16Mid?.currentBookingId).toBe(holdA.id);

    const seat17Mid = await prisma.showSeat.findUnique({ where: { id: seat17Row.id } });
    expect(seat17Mid?.status).toBe('HELD');
    expect(seat17Mid?.currentBookingId).toBe(holdA.id);

    const seat18Mid = await prisma.showSeat.findFirst({ where: { showtimeId, seatId: seatIds[18] } });
    expect(seat18Mid?.status).toBe('HELD');
    expect(seat18Mid?.currentBookingId).toBe(holdB.id);

    // Explicitly expire seat 17 in PostgreSQL without waiting 10 seconds, then retry.
    await prisma.$executeRaw`
      UPDATE show_seats
      SET hold_expires_at = clock_timestamp() - INTERVAL '1 second'
      WHERE id = ${seat17Row.id}::uuid
    `;

    const secondResult = await expireBookingHold(holdA.id);
    expect(secondResult).toEqual({ outcome: 'expired', releasedSeats: 2, showtimeId });

    const bookingAAfter = await prisma.booking.findUnique({ where: { id: holdA.id } });
    expect(bookingAAfter?.status).toBe('EXPIRED');

    const seat16After = await prisma.showSeat.findFirst({ where: { showtimeId, seatId: seatIds[16] } });
    expect(seat16After?.status).toBe('AVAILABLE');
    expect(seat16After?.currentBookingId).toBeNull();
    expect(seat16After?.holdExpiresAt).toBeNull();

    const seat17After = await prisma.showSeat.findUnique({ where: { id: seat17Row.id } });
    expect(seat17After?.status).toBe('AVAILABLE');
    expect(seat17After?.currentBookingId).toBeNull();
    expect(seat17After?.holdExpiresAt).toBeNull();

    // Seat 18 reclaimed by Customer B must remain untouched.
    const seat18After = await prisma.showSeat.findFirst({ where: { showtimeId, seatId: seatIds[18] } });
    expect(seat18After?.status).toBe('HELD');
    expect(seat18After?.currentBookingId).toBe(holdB.id);

    const itemsA = await prisma.bookingItem.findMany({ where: { bookingId: holdA.id } });
    expect(itemsA).toHaveLength(3);
  });
});
