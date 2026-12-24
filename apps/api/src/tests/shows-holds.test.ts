import crypto from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { env } from '../config/env.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';

const app = createApp();
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let organizerId = '';
let venueId = '';
let otherVenueId = '';
let showtimeId = '';
let draftShowtimeId = '';
let closedShowtimeId = '';
let pastShowtimeId = '';

const customerIds: string[] = [];
const customerTokens: string[] = [];
let seatIds: string[] = [];
let otherVenueSeatId = '';
let organizerToken = '';

function makeKey(label: string): string {
  return `m3-hold-${label}-${runId}-${crypto.randomUUID()}`;
}

beforeAll(async () => {
  const orgPassword = 'HoldsOrgPassword!123';
  const orgHash = await hashPassword(orgPassword);
  const organizer = await prisma.user.create({
    data: {
      name: 'Holds Organizer',
      email: `m3-holds-org-${runId}@stagecraft.local`,
      passwordHash: orgHash,
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const orgLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: organizer.email, password: orgPassword });
  organizerToken = orgLogin.body.accessToken as string;

  // Register 6 customers for single-user & concurrent contention tests
  for (let i = 0; i < 6; i++) {
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: `Hold Customer ${i}`,
        email: `m3-holds-cust-${i}-${runId}@stagecraft.local`,
        password: 'CustPassword!123',
      });
    customerIds.push(res.body.user.id as string);
    customerTokens.push(res.body.accessToken as string);
  }

  // Main venue with 10 seats
  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Holds Venue ${runId}`,
      city: 'Mumbai',
      address: '101 Marine Drive, Mumbai',
    },
  });
  venueId = venue.id;

  // Separate venue with 1 seat (used to test seat-not-in-showtime)
  const otherVenue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Other Venue ${runId}`,
      city: 'Pune',
      address: '22 FC Road, Pune',
    },
  });
  otherVenueId = otherVenue.id;

  const otherSeat = await prisma.seat.create({
    data: {
      venueId: otherVenueId,
      section: 'Main',
      rowLabel: 'Z',
      seatNumber: '1',
      x: 100,
      y: 100,
      isAccessible: false,
    },
  });
  otherVenueSeatId = otherSeat.id;

  const createdSeats = await Promise.all(
    Array.from({ length: 12 }, (_, idx) =>
      prisma.seat.create({
        data: {
          venueId,
          section: idx < 6 ? 'Orchestra' : 'Balcony',
          rowLabel: idx < 6 ? 'A' : 'B',
          seatNumber: String((idx % 6) + 1),
          x: 100 + (idx % 6) * 40,
          y: idx < 6 ? 130 : 200,
          isAccessible: idx === 0,
        },
      }),
    ),
  );
  seatIds = createdSeats.map((s) => s.id);

  const pubEvent = await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: `holds-pub-event-${runId}`,
      title: 'Atomic Hold Symphony',
      category: 'Classical & Jazz',
      description: 'Testing atomic multi-seat holds and row locking.',
      status: 'PUBLISHED',
    },
  });

  const draftEvent = await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: `holds-draft-event-${runId}`,
      title: 'Draft Hold Event',
      category: 'Theater',
      description: 'Should not allow holds.',
      status: 'DRAFT',
    },
  });

  const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const past = new Date(Date.now() - 60 * 60 * 1000);

  const show = await prisma.showtime.create({
    data: {
      eventId: pubEvent.id,
      startsAt: future,
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });
  showtimeId = show.id;

  const draftShow = await prisma.showtime.create({
    data: {
      eventId: draftEvent.id,
      startsAt: future,
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });
  draftShowtimeId = draftShow.id;

  const closedShow = await prisma.showtime.create({
    data: {
      eventId: pubEvent.id,
      startsAt: future,
      holdDurationSeconds: 300,
      status: 'CLOSED',
    },
  });
  closedShowtimeId = closedShow.id;

  const pastShow = await prisma.showtime.create({
    data: {
      eventId: pubEvent.id,
      startsAt: past,
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });
  pastShowtimeId = pastShow.id;

  await prisma.showSeat.createMany({
    data: createdSeats.map((seat, idx) => ({
      showtimeId,
      seatId: seat.id,
      priceMinor: idx < 6 ? 250000 : 120000,
      currencyCode: 'INR',
      status: 'AVAILABLE',
    })),
  });
});

afterAll(async () => {
  if (showtimeId) {
    await prisma.bookingItem.deleteMany({
      where: { booking: { showtimeId } },
    });
    await prisma.showSeat.deleteMany({ where: { showtimeId } });
    await prisma.booking.deleteMany({ where: { showtimeId } });
  }
  const venueIdsToDelete = [venueId, otherVenueId].filter(Boolean);
  if (venueIdsToDelete.length > 0) {
    await prisma.event.deleteMany({ where: { venueId: { in: venueIdsToDelete } } });
    await prisma.venue.deleteMany({ where: { id: { in: venueIdsToDelete } } });
  }
  const userIdsToDelete = [organizerId, ...customerIds].filter(Boolean);
  if (userIdsToDelete.length > 0) {
    await prisma.idempotencyKey.deleteMany({ where: { userId: { in: userIdsToDelete } } });
    await prisma.user.deleteMany({ where: { id: { in: userIdsToDelete } } });
  }
  await disconnectPrisma();
});

describe('Milestone 3 Step 2 — POST /api/shows/:showId/holds', () => {
  it('requires authentication (401) and CUSTOMER role (403 for ORGANIZER)', async () => {
    const unauth = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Idempotency-Key', makeKey('unauth'))
      .send({ seatIds: [seatIds[0]] });
    expect(unauth.status).toBe(401);

    const orgAttempt = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${organizerToken}`)
      .set('Idempotency-Key', makeKey('org'))
      .send({ seatIds: [seatIds[0]] });
    expect(orgAttempt.status).toBe(403);
  });

  it('1, 2, 3. creates hold atomically with exact 300s expiry, matching timestamps, and DB-derived INR prices', async () => {
    // seatIds[0] = 250000 (Orchestra), seatIds[6] = 120000 (Balcony) -> total = 370000
    const res = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[0]}`)
      .set('Idempotency-Key', makeKey('ok'))
      .send({
        seatIds: [seatIds[0], seatIds[6]],
        totalMinor: 1, // spoofed — must be ignored
        userId: customerIds[1], // spoofed — must be ignored
      });

    expect(res.status).toBe(201);
    const { booking } = res.body;
    expect(booking.status).toBe('PENDING_HOLD');
    expect(booking.totalMinor).toBe(370000);
    expect(booking.currencyCode).toBe('INR');
    expect(booking.items).toHaveLength(2);

    const dbBooking = await prisma.booking.findUnique({ where: { id: booking.id } });
    expect(dbBooking).not.toBeNull();
    expect(dbBooking!.userId).toBe(customerIds[0]);

    const dbShowSeats = await prisma.showSeat.findMany({
      where: { showtimeId, seatId: { in: [seatIds[0], seatIds[6]] } },
    });
    expect(dbShowSeats).toHaveLength(2);
    for (const ss of dbShowSeats) {
      expect(ss.status).toBe('HELD');
      expect(ss.currentBookingId).toBe(booking.id);
      expect(ss.holdExpiresAt!.getTime()).toBe(dbBooking!.expiresAt.getTime());
    }

    const diffSeconds = (dbBooking!.expiresAt.getTime() - dbBooking!.createdAt.getTime()) / 1000;
    expect(diffSeconds).toBeGreaterThanOrEqual(298);
    expect(diffSeconds).toBeLessThanOrEqual(302);
  });

  it('4 & 5. rejects more than 6 seats and duplicate seatIds with 400', async () => {
    const sevenSeats = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[0]}`)
      .set('Idempotency-Key', makeKey('seven'))
      .send({ seatIds: seatIds.slice(0, 7) });
    expect(sevenSeats.status).toBe(400);

    const duplicateSeats = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[0]}`)
      .set('Idempotency-Key', makeKey('dup'))
      .send({ seatIds: [seatIds[1], seatIds[1]] });
    expect(duplicateSeats.status).toBe(400);
  });

  it('6. rejects seat not belonging to the showtime without creating booking or items', async () => {
    const bookingsBefore = await prisma.booking.count({ where: { showtimeId } });

    const res = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[1]}`)
      .set('Idempotency-Key', makeKey('foreign-seat'))
      .send({ seatIds: [seatIds[1], otherVenueSeatId] });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('SEATS_NOT_IN_SHOWTIME');
    expect(res.body.missingSeatIds).toEqual([otherVenueSeatId]);

    expect(await prisma.booking.count({ where: { showtimeId } })).toBe(bookingsBefore);
  });

  it('7, 8, 16. rejects active HELD and BOOKED seats atomically with no partial holds or orphan bookings', async () => {
    // seatIds[0] is currently actively HELD from test #1
    const activeHeldRes = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[1]}`)
      .set('Idempotency-Key', makeKey('active-held'))
      .send({ seatIds: [seatIds[1], seatIds[0]] });

    expect(activeHeldRes.status).toBe(409);
    expect(activeHeldRes.body.error).toBe('SEATS_UNAVAILABLE');
    expect(activeHeldRes.body.conflictingSeatIds).toEqual([seatIds[0]]);

    // seatIds[1] must remain AVAILABLE (zero partial hold!)
    const seat1Row = await prisma.showSeat.findFirst({
      where: { showtimeId, seatId: seatIds[1] },
    });
    expect(seat1Row!.status).toBe('AVAILABLE');
    expect(seat1Row!.currentBookingId).toBeNull();

    // Mark seatIds[2] as BOOKED via a confirmed booking
    const confirmedBooking = await prisma.booking.create({
      data: {
        userId: customerIds[2],
        showtimeId,
        status: 'CONFIRMED',
        totalMinor: 250000,
        currencyCode: 'INR',
        expiresAt: new Date(Date.now() + 300_000),
        confirmedAt: new Date(),
      },
    });
    await prisma.showSeat.update({
      where: { showtimeId_seatId: { showtimeId, seatId: seatIds[2] } },
      data: {
        status: 'BOOKED',
        currentBookingId: confirmedBooking.id,
        holdExpiresAt: null,
      },
    });

    const bookedRes = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[1]}`)
      .set('Idempotency-Key', makeKey('booked'))
      .send({ seatIds: [seatIds[1], seatIds[2]] });

    expect(bookedRes.status).toBe(409);
    expect(bookedRes.body.error).toBe('SEATS_UNAVAILABLE');
    expect(bookedRes.body.conflictingSeatIds).toEqual([seatIds[2]]);

    const seat1AfterBooked = await prisma.showSeat.findFirst({
      where: { showtimeId, seatId: seatIds[1] },
    });
    expect(seat1AfterBooked!.status).toBe('AVAILABLE');
  });

  it('9. reclaims an expired HELD seat without overwriting the old booking history', async () => {
    const oldKey = makeKey('old-expiring');
    const oldHold = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[1]}`)
      .set('Idempotency-Key', oldKey)
      .send({ seatIds: [seatIds[3]] });
    expect(oldHold.status).toBe(201);
    const oldBookingId = oldHold.body.booking.id as string;

    // Expire hold directly in PostgreSQL
    const pastExpiry = new Date(Date.now() - 5000);
    await prisma.booking.update({
      where: { id: oldBookingId },
      data: { expiresAt: pastExpiry },
    });
    await prisma.showSeat.update({
      where: { showtimeId_seatId: { showtimeId, seatId: seatIds[3] } },
      data: { holdExpiresAt: pastExpiry },
    });

    // Customer 2 reclaims seatIds[3]
    const reclaimRes = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[2]}`)
      .set('Idempotency-Key', makeKey('reclaim'))
      .send({ seatIds: [seatIds[3]] });
    expect(reclaimRes.status).toBe(201);
    const newBookingId = reclaimRes.body.booking.id as string;
    expect(newBookingId).not.toBe(oldBookingId);

    const dbSeat = await prisma.showSeat.findFirst({
      where: { showtimeId, seatId: seatIds[3] },
    });
    expect(dbSeat!.status).toBe('HELD');
    expect(dbSeat!.currentBookingId).toBe(newBookingId);

    // Old booking history remains intact
    const oldItems = await prisma.bookingItem.findMany({ where: { bookingId: oldBookingId } });
    expect(oldItems).toHaveLength(1);
  });

  it('10. rejects unpublished, closed, and started showtimes with 404', async () => {
    for (const badShowId of [draftShowtimeId, closedShowtimeId, pastShowtimeId]) {
      const res = await request(app)
        .post(`/api/shows/${badShowId}/holds`)
        .set('Authorization', `Bearer ${customerTokens[0]}`)
        .set('Idempotency-Key', makeKey('bad-show'))
        .send({ seatIds: [seatIds[4]] });
      expect(res.status).toBe(404);
      expect(res.body.error).toBe('SHOWTIME_NOT_FOUND');
    }
  });

  it('11. rejects missing or blank Idempotency-Key header with 400', async () => {
    const missing = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[0]}`)
      .send({ seatIds: [seatIds[4]] });
    expect(missing.status).toBe(400);

    const blank = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[0]}`)
      .set('Idempotency-Key', '   ')
      .send({ seatIds: [seatIds[4]] });
    expect(blank.status).toBe(400);
  });

  it('12 & 13. same key + same request (even unsorted) replays original response; different request returns 409', async () => {
    const key = makeKey('idemp');
    const first = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[3]}`)
      .set('Idempotency-Key', key)
      .send({ seatIds: [seatIds[4], seatIds[5]] });
    expect(first.status).toBe(201);

    // Same seats in reverse order -> canonical hash matches -> replay exact response
    const replay = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[3]}`)
      .set('Idempotency-Key', key)
      .send({ seatIds: [seatIds[5], seatIds[4]] });
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(first.body);

    // Different seat set with same key -> 409 IDEMPOTENCY_KEY_CONFLICT
    const conflict = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[3]}`)
      .set('Idempotency-Key', key)
      .send({ seatIds: [seatIds[7]] });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toBe('IDEMPOTENCY_KEY_CONFLICT');

    // Original idempotency record was NOT overwritten
    const replayAgain = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[3]}`)
      .set('Idempotency-Key', key)
      .send({ seatIds: [seatIds[4], seatIds[5]] });
    expect(replayAgain.status).toBe(201);
    expect(replayAgain.body.booking.id).toBe(first.body.booking.id);
  });

  it('14. concurrent hold attempts by 6 customers for the same seat allow exactly 1 winner', async () => {
    const targetSeatId = seatIds[7];

    const results = await Promise.all(
      customerTokens.map((token, idx) =>
        request(app)
          .post(`/api/shows/${showtimeId}/holds`)
          .set('Authorization', `Bearer ${token}`)
          .set('Idempotency-Key', makeKey(`race-single-${idx}`))
          .send({ seatIds: [targetSeatId] }),
      ),
    );

    const winners = results.filter((r) => r.status === 201);
    const losers = results.filter((r) => r.status === 409);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(5);

    const winningBookingId = winners[0].body.booking.id as string;
    const dbSeat = await prisma.showSeat.findFirst({
      where: { showtimeId, seatId: targetSeatId },
    });
    expect(dbSeat!.status).toBe('HELD');
    expect(dbSeat!.currentBookingId).toBe(winningBookingId);
  });

  it('15. concurrent overlapping opposite-order hold requests do not deadlock and leave no partial holds', async () => {
    const seatA = seatIds[8];
    const seatB = seatIds[9];
    const seatC = seatIds[10];

    const [res1, res2] = await Promise.all([
      request(app)
        .post(`/api/shows/${showtimeId}/holds`)
        .set('Authorization', `Bearer ${customerTokens[0]}`)
        .set('Idempotency-Key', makeKey('overlap-1'))
        .send({ seatIds: [seatA, seatB] }),
      request(app)
        .post(`/api/shows/${showtimeId}/holds`)
        .set('Authorization', `Bearer ${customerTokens[1]}`)
        .set('Idempotency-Key', makeKey('overlap-2'))
        .send({ seatIds: [seatC, seatB, seatA] }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const winner = res1.status === 201 ? res1 : res2;
    const winnerBookingId = winner.body.booking.id as string;
    const winnerSeats = await prisma.showSeat.findMany({
      where: { showtimeId, seatId: { in: [seatA, seatB, seatC] } },
    });

    for (const ss of winnerSeats) {
      if (ss.status === 'HELD') {
        expect(ss.currentBookingId).toBe(winnerBookingId);
      } else {
        expect(ss.status).toBe('AVAILABLE');
        expect(ss.currentBookingId).toBeNull();
      }
    }
  });

  it('17. persists and replays deterministic 409 SEATS_UNAVAILABLE failures for the same Idempotency-Key', async () => {
    const failKey = makeKey('replay-409');
    // seatIds[0] is already HELD -> fails with 409
    const firstFail = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[4]}`)
      .set('Idempotency-Key', failKey)
      .send({ seatIds: [seatIds[0]] });

    expect(firstFail.status).toBe(409);
    expect(firstFail.body.error).toBe('SEATS_UNAVAILABLE');

    // Even if seatIds[0] is manually returned to AVAILABLE in DB, retrying the SAME key replays 409
    await prisma.showSeat.update({
      where: { showtimeId_seatId: { showtimeId, seatId: seatIds[0] } },
      data: { status: 'AVAILABLE', currentBookingId: null, holdExpiresAt: null },
    });

    const replayFail = await request(app)
      .post(`/api/shows/${showtimeId}/holds`)
      .set('Authorization', `Bearer ${customerTokens[4]}`)
      .set('Idempotency-Key', failKey)
      .send({ seatIds: [seatIds[0]] });

    expect(replayFail.status).toBe(409);
    expect(replayFail.body).toEqual(firstFail.body);
  });

  it('revalidates showtime eligibility AFTER acquiring show_seats lock when showtime starts while blocked', async () => {
    // Dedicated showtime & event for this test so main showtimeId is untouched
    const raceEvent = await prisma.event.create({
      data: {
        organizerId,
        venueId,
        slug: `holds-lock-race-${runId}`,
        title: 'Lock Wait Expiry Event',
        category: 'Theater',
        description: 'Tests post-lock showtime revalidation.',
        status: 'PUBLISHED',
      },
    });

    const raceShowtime = await prisma.showtime.create({
      data: {
        eventId: raceEvent.id,
        startsAt: new Date(Date.now() + 60_000),
        holdDurationSeconds: 300,
        status: 'ON_SALE',
      },
    });

    await prisma.showSeat.create({
      data: {
        showtimeId: raceShowtime.id,
        seatId: seatIds[11],
        priceMinor: 120000,
        currencyCode: 'INR',
        status: 'AVAILABLE',
      },
    });

    const blocker = new pg.Client({ connectionString: env.DATABASE_URL });
    const observer = new pg.Client({ connectionString: env.DATABASE_URL });
    await blocker.connect();
    await observer.connect();

    try {
      // 1. Blocker acquires exclusive FOR UPDATE lock on the target show_seats row
      await blocker.query('BEGIN');
      await blocker.query(
        'SELECT id FROM show_seats WHERE showtime_id = $1::uuid AND seat_id = $2::uuid FOR UPDATE',
        [raceShowtime.id, seatIds[11]],
      );

      // 2. Start the hold request immediately using .end() (Supertest is lazy until .end/.then)
      const holdPromise = new Promise<request.Response>((resolve, reject) => {
        request(app)
          .post(`/api/shows/${raceShowtime.id}/holds`)
          .set('Authorization', `Bearer ${customerTokens[5]}`)
          .set('Idempotency-Key', makeKey('post-lock-expired'))
          .send({ seatIds: [seatIds[11]] })
          .end((err, res) => (err ? reject(err) : resolve(res)));
      });

      // 3. Deterministically wait until PostgreSQL confirms the hold query is blocked on a lock
      let isBlocked = false;
      for (let attempt = 0; attempt < 50; attempt++) {
        const res = await observer.query<{ cnt: number }>(`
          SELECT COUNT(*)::int AS cnt
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND state = 'active'
            AND query LIKE '%FROM show_seats%'
        `);
        if (res.rows[0].cnt > 0) {
          isBlocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(isBlocked).toBe(true);

      // 4. Advance showtime into the past BEFORE releasing the seat lock
      await blocker.query(
        "UPDATE showtimes SET starts_at = clock_timestamp() - interval '1 second' WHERE id = $1::uuid",
        [raceShowtime.id],
      );
      await blocker.query('COMMIT');

      // 5. Hold request acquires lock, captures db_now, revalidates showtime, and MUST reject with 404
      const holdRes = await holdPromise;
      expect(holdRes.status).toBe(404);
      expect(holdRes.body.error).toBe('SHOWTIME_NOT_FOUND');

      // Verify zero bookings created and seat remains AVAILABLE
      expect(await prisma.booking.count({ where: { showtimeId: raceShowtime.id } })).toBe(0);
      const seatAfter = await prisma.showSeat.findFirst({
        where: { showtimeId: raceShowtime.id, seatId: seatIds[11] },
      });
      expect(seatAfter!.status).toBe('AVAILABLE');
      expect(seatAfter!.currentBookingId).toBeNull();
    } finally {
      await blocker.query('ROLLBACK').catch(() => {});
      await blocker.end();
      await observer.end();
      await prisma.showSeat.deleteMany({ where: { showtimeId: raceShowtime.id } });
      await prisma.showtime.deleteMany({ where: { id: raceShowtime.id } });
      await prisma.event.deleteMany({ where: { id: raceEvent.id } });
    }
  });
});
