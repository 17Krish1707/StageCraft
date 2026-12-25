import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { provisionOrganizerAccount } from '../modules/auth/provision-organizer.js';
import { expireBookingHold } from '../modules/bookings/hold-expiry-worker.service.js';
import { processVerifiedProviderPayment } from '../modules/payments/payment-processing.service.js';

const app = createApp({
  rateLimitPolicies: {
    authIp: { limit: 1000, windowMs: 60_000 },
    holdIp: { limit: 1000, windowMs: 60_000 },
    holdUser: { limit: 1000, windowMs: 60_000 },
  },
});

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const createdEmails: string[] = [];
const customerTokens: string[] = [];
const customerIds: string[] = [];

let organizerToken = '';
let venueId = '';
let eventId = '';
let showtimeId = '';
let showSeatIds: string[] = [];

/**
 * Reusable read-only SQL invariant checker scoped to the specified showtimes.
 * Verifies core booking, seat-ownership, and payment invariants directly in PostgreSQL.
 */
async function assertDatabaseInvariants(targetShowtimeIds: string[]): Promise<void> {
  // 1. No seat referenced by more than one CONFIRMED booking.
  const duplicateConfirmedSeats = await prisma.$queryRaw<
    Array<{ show_seat_id: string; cnt: number }>
  >`
    SELECT bi.show_seat_id, COUNT(*)::int AS cnt
    FROM booking_items bi
    INNER JOIN bookings b ON b.id = bi.booking_id
    WHERE b.showtime_id = ANY(${targetShowtimeIds}::uuid[])
      AND b.status = 'CONFIRMED'
    GROUP BY bi.show_seat_id
    HAVING COUNT(*) > 1
  `;
  expect(duplicateConfirmedSeats).toEqual([]);

  // 2. Every CONFIRMED booking's seats are BOOKED and owned by that booking.
  const brokenConfirmedOwnership = await prisma.$queryRaw<
    Array<{ booking_id: string; show_seat_id: string; status: string; current_booking_id: string | null }>
  >`
    SELECT b.id AS booking_id, bi.show_seat_id, ss.status::text AS status, ss.current_booking_id
    FROM bookings b
    INNER JOIN booking_items bi ON bi.booking_id = b.id
    INNER JOIN show_seats ss ON ss.id = bi.show_seat_id
    WHERE b.showtime_id = ANY(${targetShowtimeIds}::uuid[])
      AND b.status = 'CONFIRMED'
      AND (ss.status <> 'BOOKED' OR ss.current_booking_id <> b.id)
  `;
  expect(brokenConfirmedOwnership).toEqual([]);

  // 3. No EXPIRED or CANCELLED booking actively owns an unexpired HELD seat.
  const staleOwnedHolds = await prisma.$queryRaw<
    Array<{ booking_id: string; show_seat_id: string }>
  >`
    SELECT b.id AS booking_id, ss.id AS show_seat_id
    FROM bookings b
    INNER JOIN show_seats ss ON ss.current_booking_id = b.id
    WHERE b.showtime_id = ANY(${targetShowtimeIds}::uuid[])
      AND b.status IN ('EXPIRED', 'CANCELLED')
      AND ss.status = 'HELD'
      AND ss.hold_expires_at > NOW()
  `;
  expect(staleOwnedHolds).toEqual([]);

  // 4. No duplicate active (non-FAILED) payment attempts per booking.
  const duplicateActiveAttempts = await prisma.$queryRaw<
    Array<{ booking_id: string; cnt: number }>
  >`
    SELECT pa.booking_id, COUNT(*)::int AS cnt
    FROM payment_attempts pa
    INNER JOIN bookings b ON b.id = pa.booking_id
    WHERE b.showtime_id = ANY(${targetShowtimeIds}::uuid[])
      AND pa.status <> 'FAILED'
    GROUP BY pa.booking_id
    HAVING COUNT(*) > 1
  `;
  expect(duplicateActiveAttempts).toEqual([]);

  // 5. ShowSeat state consistency (no AVAILABLE seat with booking/expiry; no HELD/BOOKED without booking).
  const inconsistentSeats = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM show_seats
    WHERE showtime_id = ANY(${targetShowtimeIds}::uuid[])
      AND (
        (status = 'AVAILABLE' AND (current_booking_id IS NOT NULL OR hold_expires_at IS NOT NULL))
        OR (status = 'HELD' AND (current_booking_id IS NULL OR hold_expires_at IS NULL))
        OR (status = 'BOOKED' AND (current_booking_id IS NULL OR hold_expires_at IS NOT NULL))
      )
  `;
  expect(inconsistentSeats).toEqual([]);
}

beforeAll(async () => {
  const orgEmail = `m64-org-${runId}@stagecraft.local`;
  createdEmails.push(orgEmail);

  await provisionOrganizerAccount({
    name: 'M64 Reliability Organizer',
    email: orgEmail,
    password: 'OrgPassword!123',
  });

  const orgLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: orgEmail, password: 'OrgPassword!123' });
  organizerToken = orgLogin.body.accessToken as string;

  // Create 20 isolated customers in parallel batches
  for (let i = 0; i < 20; i += 1) {
    const email = `m64-cust-${i}-${runId}@stagecraft.local`;
    createdEmails.push(email);
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: `M64 Customer ${i}`, email, password: 'CustPassword!123' });
    customerTokens.push(res.body.accessToken as string);
    customerIds.push(res.body.user.id as string);
  }

  const venueRes = await request(app)
    .post('/api/organizer/venues')
    .set('Authorization', `Bearer ${organizerToken}`)
    .send({
      name: `M64 Hall ${runId}`,
      city: 'Bengaluru',
      address: '100 Concurrency Avenue, Bengaluru',
    });
  venueId = venueRes.body.venue.id as string;

  await request(app)
    .post(`/api/organizer/venues/${venueId}/seats`)
    .set('Authorization', `Bearer ${organizerToken}`)
    .send({
      sections: [
        {
          name: 'Orchestra',
          rows: ['A', 'B'],
          seatsPerRow: 6,
          accessibleSeats: [],
        },
      ],
    });

  const eventRes = await request(app)
    .post('/api/organizer/events')
    .set('Authorization', `Bearer ${organizerToken}`)
    .send({
      venueId,
      title: `M64 Reliability Show ${runId}`,
      slug: `m64-reliability-${runId}`,
      category: 'Classical',
      description: 'Dedicated isolated showtime for M6.4A concurrency verification.',
    });
  eventId = eventRes.body.event.id as string;

  const futureStart = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const showRes = await request(app)
    .post(`/api/organizer/events/${eventId}/showtimes`)
    .set('Authorization', `Bearer ${organizerToken}`)
    .send({
      startsAt: futureStart,
      status: 'ON_SALE',
      sectionPrices: [{ section: 'Orchestra', priceMinor: 150000 }],
    });
  showtimeId = showRes.body.showtime.id as string;

  await request(app)
    .patch(`/api/organizer/events/${eventId}/publish`)
    .set('Authorization', `Bearer ${organizerToken}`);

  const seats = await prisma.showSeat.findMany({
    where: { showtimeId },
    orderBy: { id: 'asc' },
    select: { id: true, seatId: true },
  });
  showSeatIds = seats.map((s) => s.seatId);
});

afterAll(async () => {
  if (eventId) {
    const bookings = await prisma.booking.findMany({
      where: { showtime: { eventId } },
      select: { id: true },
    });
    const bookingIds = bookings.map((b) => b.id);
    if (bookingIds.length > 0) {
      await prisma.refund.deleteMany({
        where: { paymentTransaction: { paymentAttempt: { bookingId: { in: bookingIds } } } },
      });
      await prisma.paymentTransaction.deleteMany({
        where: { paymentAttempt: { bookingId: { in: bookingIds } } },
      });
      await prisma.paymentAttempt.deleteMany({ where: { bookingId: { in: bookingIds } } });
      await prisma.bookingItem.deleteMany({ where: { bookingId: { in: bookingIds } } });
      await prisma.showSeat.updateMany({
        where: { currentBookingId: { in: bookingIds } },
        data: { status: 'AVAILABLE', currentBookingId: null, holdExpiresAt: null },
      });
      await prisma.booking.deleteMany({ where: { id: { in: bookingIds } } });
    }
    await prisma.event.deleteMany({ where: { id: eventId } });
  }

  if (venueId) {
    await prisma.venue.deleteMany({ where: { id: venueId } });
  }

  if (createdEmails.length > 0) {
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
  }

  await disconnectPrisma();
});

describe('M6.4A — High-Contention PostgreSQL Concurrency & Invariants', () => {
  it('1. 20 concurrent customers contending for the same seat allow exactly 1 active hold', async () => {
    const hotSeatId = showSeatIds[0];

    const responses = await Promise.all(
      customerTokens.map((token, idx) =>
        request(app)
          .post(`/api/shows/${showtimeId}/holds`)
          .set('Authorization', `Bearer ${token}`)
          .set('Idempotency-Key', `m64-20way-${runId}-${idx}`)
          .send({ seatIds: [hotSeatId] }),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const conflicts = responses.filter((r) => r.status === 409);

    expect(created).toHaveLength(1);
    expect(conflicts).toHaveLength(19);
    for (const conflict of conflicts) {
      expect(conflict.body.error).toBe('SEATS_UNAVAILABLE');
    }

    const winnerBookingId = created[0].body.booking.id as string;
    const seatRow = await prisma.showSeat.findUniqueOrThrow({
      where: { showtimeId_seatId: { showtimeId, seatId: hotSeatId } },
    });
    expect(seatRow.status).toBe('HELD');
    expect(seatRow.currentBookingId).toBe(winnerBookingId);

    const activeBookingsOnSeat = await prisma.booking.count({
      where: {
        showtimeId,
        status: 'PENDING_HOLD',
        items: { some: { showSeatId: seatRow.id } },
      },
    });
    expect(activeBookingsOnSeat).toBe(1);

    await assertDatabaseInvariants([showtimeId]);
  });

  it('2. allows concurrent holds for disjoint seats in the same showtime', async () => {
    const disjointSeatIds = showSeatIds.slice(1, 7); // 6 independent seats

    const responses = await Promise.all(
      disjointSeatIds.map((seatId, idx) =>
        request(app)
          .post(`/api/shows/${showtimeId}/holds`)
          .set('Authorization', `Bearer ${customerTokens[idx]}`)
          .set('Idempotency-Key', `m64-disjoint-${runId}-${idx}`)
          .send({ seatIds: [seatId] }),
      ),
    );

    for (const res of responses) {
      expect(res.status).toBe(201);
    }

    const bookingIds = new Set(responses.map((r) => r.body.booking.id as string));
    expect(bookingIds.size).toBe(6);

    const seatRows = await prisma.showSeat.findMany({
      where: { showtimeId, seatId: { in: disjointSeatIds } },
    });
    expect(seatRows.every((row) => row.status === 'HELD' && row.currentBookingId !== null)).toBe(true);

    await assertDatabaseInvariants([showtimeId]);
  });

  it('3. handles opposite-order overlapping multi-seat holds without deadlocks or partial holds', async () => {
    const seatA = showSeatIds[7];
    const seatB = showSeatIds[8];

    const [res1, res2] = await Promise.all([
      request(app)
        .post(`/api/shows/${showtimeId}/holds`)
        .set('Authorization', `Bearer ${customerTokens[10]}`)
        .set('Idempotency-Key', `m64-deadlock-a-${runId}`)
        .send({ seatIds: [seatA, seatB] }),
      request(app)
        .post(`/api/shows/${showtimeId}/holds`)
        .set('Authorization', `Bearer ${customerTokens[11]}`)
        .set('Idempotency-Key', `m64-deadlock-b-${runId}`)
        .send({ seatIds: [seatB, seatA] }),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const winner = res1.status === 201 ? res1 : res2;
    const winnerBookingId = winner.body.booking.id as string;

    const contestedSeats = await prisma.showSeat.findMany({
      where: { showtimeId, seatId: { in: [seatA, seatB] } },
    });
    expect(contestedSeats).toHaveLength(2);
    for (const row of contestedSeats) {
      expect(row.status).toBe('HELD');
      expect(row.currentBookingId).toBe(winnerBookingId);
    }

    await assertDatabaseInvariants([showtimeId]);
  });

  it('4. races hold expiry worker against payment verification without corrupting booking or seat state', async () => {
    const raceSeatId = showSeatIds[9];
    const holdRes = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[15]}`)
      .set('Idempotency-Key', `m64-race-${runId}`)
      .send({ seatIds: [raceSeatId] });
    expect(holdRes.status).toBe(201);

    const bookingId = holdRes.body.booking.id as string;
    const attemptOrderId = `order_m64_race_${runId}`;
    const paymentId = `pay_m64_race_${runId}`;

    const attempt = await prisma.paymentAttempt.create({
      data: {
        bookingId,
        provider: 'RAZORPAY',
        idempotencyKey: `idem-m64-race-${runId}`,
        providerOrderId: attemptOrderId,
        amountMinor: 150000,
        currencyCode: 'INR',
        status: 'ORDER_CREATED',
      },
    });

    // Move hold expiry into the past so the expiry worker and payment verification race on the same row.
    await prisma.$executeRaw`
      UPDATE bookings
      SET expires_at = clock_timestamp() - INTERVAL '1 second'
      WHERE id = ${bookingId}::uuid
    `;
    await prisma.$executeRaw`
      UPDATE show_seats
      SET hold_expires_at = clock_timestamp() - INTERVAL '1 second'
      WHERE current_booking_id = ${bookingId}::uuid
    `;

    const [expiryResult, verifyResult] = await Promise.all([
      expireBookingHold(bookingId),
      processVerifiedProviderPayment({
        bookingId,
        paymentAttemptId: attempt.id,
        expectedOrderId: attemptOrderId,
        providerPayment: {
          id: paymentId,
          entity: 'payment',
          amount: 150000,
          currency: 'INR',
          status: 'captured',
          captured: true,
          order_id: attemptOrderId,
          created_at: Math.floor(Date.now() / 1000),
        },
      }),
    ]);

    expect(['expired', 'skipped']).toContain(expiryResult.outcome);
    expect([200, 409]).toContain(verifyResult.status);

    const finalBooking = await prisma.booking.findUniqueOrThrow({
      where: { id: bookingId },
    });
    const finalSeat = await prisma.showSeat.findUniqueOrThrow({
      where: { showtimeId_seatId: { showtimeId, seatId: raceSeatId } },
    });

    // Valid terminal states ONLY:
    if (finalBooking.status === 'CONFIRMED') {
      expect(finalSeat.status).toBe('BOOKED');
      expect(finalSeat.currentBookingId).toBe(bookingId);
    } else {
      expect(finalBooking.status).toBe('EXPIRED');
      // Never BOOKED after expiry. Depending on lock winner:
      // - If expireBookingHold ran second or before verification locked the booking, seat is AVAILABLE.
      // - If payment verification lazily marked the booking EXPIRED while holding the lock,
      //   the seat may remain HELD with an already-expired hold_expires_at until the next worker pass.
      expect(finalSeat.status).not.toBe('BOOKED');
      if (finalSeat.status === 'AVAILABLE') {
        expect(finalSeat.currentBookingId).toBeNull();
      } else {
        expect(finalSeat.status).toBe('HELD');
        expect(finalSeat.holdExpiresAt).not.toBeNull();
        expect(finalSeat.holdExpiresAt!.getTime()).toBeLessThanOrEqual(Date.now());
      }
      // Late capture after expiry must have recorded a refund row.
      const refundCount = await prisma.refund.count({
        where: { paymentTransaction: { paymentAttemptId: attempt.id } },
      });
      expect(refundCount).toBe(1);
    }

    expect(crypto.randomUUID().length).toBeGreaterThan(0);
    await assertDatabaseInvariants([showtimeId]);
  });
});
