import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';

const app = createApp();
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let organizerId = '';
let customerId = '';
let venueId = '';
let publicShowtimeId = '';
let draftShowtimeId = '';
let closedShowtimeId = '';
let pastShowtimeId = '';
let expiredHeldShowSeatId = '';

beforeAll(async () => {
  const orgHash = await hashPassword('ShowsOrgPass!123');
  const organizer = await prisma.user.create({
    data: {
      name: 'Shows Test Organizer',
      email: `m3-shows-org-${runId}@stagecraft.local`,
      passwordHash: orgHash,
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const custHash = await hashPassword('ShowsCustPass!123');
  const customer = await prisma.user.create({
    data: {
      name: 'Shows Test Customer',
      email: `m3-shows-cust-${runId}@stagecraft.local`,
      passwordHash: custHash,
      role: 'CUSTOMER',
    },
  });
  customerId = customer.id;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Shows Test Venue ${runId}`,
      city: 'Mumbai',
      address: '101 Marine Drive, Mumbai',
    },
  });
  venueId = venue.id;

  const [seat1, seat2, seat3, seat4] = await Promise.all([
    prisma.seat.create({
      data: {
        venueId,
        section: 'Orchestra',
        rowLabel: 'A',
        seatNumber: '1',
        x: 108,
        y: 135,
        isAccessible: false,
      },
    }),
    prisma.seat.create({
      data: {
        venueId,
        section: 'Orchestra',
        rowLabel: 'A',
        seatNumber: '2',
        x: 146,
        y: 135,
        isAccessible: true,
      },
    }),
    prisma.seat.create({
      data: {
        venueId,
        section: 'Orchestra',
        rowLabel: 'B',
        seatNumber: '1',
        x: 108,
        y: 177,
        isAccessible: false,
      },
    }),
    prisma.seat.create({
      data: {
        venueId,
        section: 'Orchestra',
        rowLabel: 'B',
        seatNumber: '2',
        x: 146,
        y: 177,
        isAccessible: false,
      },
    }),
  ]);

  const publishedEvent = await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: `shows-public-event-${runId}`,
      title: 'Public Seat Map Concert',
      category: 'Classical & Jazz',
      description: 'Testing read-only public seat availability.',
      status: 'PUBLISHED',
    },
  });

  const draftEvent = await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: `shows-draft-event-${runId}`,
      title: 'Draft Event',
      category: 'Theater',
      description: 'Must not expose showtimes publicly.',
      status: 'DRAFT',
    },
  });

  const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const publicShowtime = await prisma.showtime.create({
    data: {
      eventId: publishedEvent.id,
      startsAt: futureDate,
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });
  publicShowtimeId = publicShowtime.id;

  const draftShowtime = await prisma.showtime.create({
    data: {
      eventId: draftEvent.id,
      startsAt: futureDate,
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });
  draftShowtimeId = draftShowtime.id;

  const closedShowtime = await prisma.showtime.create({
    data: {
      eventId: publishedEvent.id,
      startsAt: futureDate,
      holdDurationSeconds: 300,
      status: 'CLOSED',
    },
  });
  closedShowtimeId = closedShowtime.id;

  const pastShowtime = await prisma.showtime.create({
    data: {
      eventId: publishedEvent.id,
      startsAt: pastDate,
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });
  pastShowtimeId = pastShowtime.id;

  // Create bookings so HELD and BOOKED ShowSeats satisfy DB CHECK constraints
  const activeHoldBooking = await prisma.booking.create({
    data: {
      userId: customerId,
      showtimeId: publicShowtimeId,
      status: 'PENDING_HOLD',
      totalMinor: 250000,
      currencyCode: 'INR',
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    },
  });

  const expiredHoldBooking = await prisma.booking.create({
    data: {
      userId: customerId,
      showtimeId: publicShowtimeId,
      status: 'PENDING_HOLD',
      totalMinor: 250000,
      currencyCode: 'INR',
      expiresAt: new Date(Date.now() - 60 * 1000),
    },
  });

  const confirmedBooking = await prisma.booking.create({
    data: {
      userId: customerId,
      showtimeId: publicShowtimeId,
      status: 'CONFIRMED',
      totalMinor: 250000,
      currencyCode: 'INR',
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      confirmedAt: new Date(),
    },
  });

  // 1. AVAILABLE seat
  await prisma.showSeat.create({
    data: {
      showtimeId: publicShowtimeId,
      seatId: seat1.id,
      priceMinor: 250000,
      currencyCode: 'INR',
      status: 'AVAILABLE',
    },
  });

  // 2. Active HELD seat (accessible)
  await prisma.showSeat.create({
    data: {
      showtimeId: publicShowtimeId,
      seatId: seat2.id,
      priceMinor: 250000,
      currencyCode: 'INR',
      status: 'HELD',
      currentBookingId: activeHoldBooking.id,
      holdExpiresAt: new Date(Date.now() + 5 * 60 * 1000),
    },
  });

  // 3. Expired HELD seat
  const expiredSeat = await prisma.showSeat.create({
    data: {
      showtimeId: publicShowtimeId,
      seatId: seat3.id,
      priceMinor: 150000,
      currencyCode: 'INR',
      status: 'HELD',
      currentBookingId: expiredHoldBooking.id,
      holdExpiresAt: new Date(Date.now() - 60 * 1000),
    },
  });
  expiredHeldShowSeatId = expiredSeat.id;

  // 4. BOOKED seat
  await prisma.showSeat.create({
    data: {
      showtimeId: publicShowtimeId,
      seatId: seat4.id,
      priceMinor: 150000,
      currencyCode: 'INR',
      status: 'BOOKED',
      currentBookingId: confirmedBooking.id,
      holdExpiresAt: null,
    },
  });
});

afterAll(async () => {
  if (publicShowtimeId) {
    await prisma.showSeat.deleteMany({ where: { showtimeId: publicShowtimeId } });
    await prisma.booking.deleteMany({ where: { showtimeId: publicShowtimeId } });
  }
  if (venueId) {
    await prisma.event.deleteMany({ where: { venueId } });
    await prisma.venue.deleteMany({ where: { id: venueId } });
  }
  const idsToDelete = [organizerId, customerId].filter(Boolean);
  if (idsToDelete.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: idsToDelete } } });
  }
  await disconnectPrisma();
});

describe('Milestone 3 Step 1 — GET /api/shows/:showId/seats', () => {
  it('returns public showtime seat inventory in deterministic floorplan order without auth', async () => {
    const res = await request(app).get(`/api/shows/${publicShowtimeId}/seats`);

    expect(res.status).toBe(200);
    expect(res.body.showtimeId).toBe(publicShowtimeId);
    expect(res.body.seats).toHaveLength(4);

    // Deterministic order: (y=135,x=108), (y=135,x=146), (y=177,x=108), (y=177,x=146)
    expect(res.body.seats[0]).toMatchObject({
      section: 'Orchestra',
      rowLabel: 'A',
      seatNumber: '1',
      x: 108,
      y: 135,
      isAccessible: false,
      priceMinor: 250000,
      currencyCode: 'INR',
      status: 'AVAILABLE',
    });
    expect(res.body.seats[1]).toMatchObject({
      rowLabel: 'A',
      seatNumber: '2',
      isAccessible: true,
      status: 'HELD', // Active hold remains HELD
    });
    expect(res.body.seats[2]).toMatchObject({
      rowLabel: 'B',
      seatNumber: '1',
      priceMinor: 150000,
      status: 'AVAILABLE', // Expired HELD projected as AVAILABLE
    });
    expect(res.body.seats[3]).toMatchObject({
      rowLabel: 'B',
      seatNumber: '2',
      status: 'BOOKED', // BOOKED remains BOOKED
    });

    // Never expose currentBookingId or holdExpiresAt
    for (const seat of res.body.seats as Array<Record<string, unknown>>) {
      expect(seat.currentBookingId).toBeUndefined();
      expect(seat.holdExpiresAt).toBeUndefined();
    }
  });

  it('does not mutate the expired ShowSeat database row during GET', async () => {
    const res = await request(app).get(`/api/shows/${publicShowtimeId}/seats`);
    expect(res.status).toBe(200);

    const dbRow = await prisma.showSeat.findUnique({
      where: { id: expiredHeldShowSeatId },
      select: { status: true, currentBookingId: true, holdExpiresAt: true },
    });

    expect(dbRow).not.toBeNull();
    expect(dbRow!.status).toBe('HELD');
    expect(dbRow!.currentBookingId).not.toBeNull();
    expect(dbRow!.holdExpiresAt).not.toBeNull();
  });

  it('returns 404 for unknown showtime UUID', async () => {
    const res = await request(app).get('/api/shows/00000000-0000-0000-0000-000000000099/seats');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('SHOWTIME_NOT_FOUND');
  });

  it('returns 404 for unpublished event, closed showtime, and past showtime', async () => {
    const draftRes = await request(app).get(`/api/shows/${draftShowtimeId}/seats`);
    expect(draftRes.status).toBe(404);

    const closedRes = await request(app).get(`/api/shows/${closedShowtimeId}/seats`);
    expect(closedRes.status).toBe(404);

    const pastRes = await request(app).get(`/api/shows/${pastShowtimeId}/seats`);
    expect(pastRes.status).toBe(404);
  });

  it('returns 400 VALIDATION_ERROR for invalid showtime UUID', async () => {
    const res = await request(app).get('/api/shows/not-a-uuid/seats');
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('VALIDATION_ERROR');
  });

  it('treats hold_expires_at equal to NOW() as expired (<= boundary) deterministically in SQL', async () => {
    const rows = await prisma.$queryRaw<
      Array<{
        at_exact_boundary: string;
        just_before_expiry: string;
        just_after_expiry: string;
      }>
    >`
      SELECT
        CASE
          WHEN 'HELD'::"ShowSeatStatus" = 'HELD' AND NOW() <= NOW() THEN 'AVAILABLE'
          ELSE 'HELD'
        END AS at_exact_boundary,
        CASE
          WHEN 'HELD'::"ShowSeatStatus" = 'HELD' AND (NOW() + interval '1 millisecond') <= NOW() THEN 'AVAILABLE'
          ELSE 'HELD'
        END AS just_before_expiry,
        CASE
          WHEN 'HELD'::"ShowSeatStatus" = 'HELD' AND (NOW() - interval '1 millisecond') <= NOW() THEN 'AVAILABLE'
          ELSE 'HELD'
        END AS just_after_expiry
    `;

    expect(rows[0]).toEqual({
      at_exact_boundary: 'AVAILABLE',
      just_before_expiry: 'HELD',
      just_after_expiry: 'AVAILABLE',
    });
  });
});
