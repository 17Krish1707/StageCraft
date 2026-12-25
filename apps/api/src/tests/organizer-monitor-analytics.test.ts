import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';
import { provisionOrganizerAccount } from '../modules/auth/provision-organizer.js';

const app = createApp({
  rateLimitPolicies: {
    authIp: { limit: 1000, windowMs: 60_000 },
  },
});

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const NONEXISTENT_UUID = '00000000-0000-4000-8000-000000000099';

const createdEmails: string[] = [];
const createdVenueIds: string[] = [];
const createdEventIds: string[] = [];

let orgAToken = '';
let orgBToken = '';
let orgEmptyToken = '';
let adminToken = '';
let customerToken = '';
let customerId = '';

let orgAVenueId = '';
let orgBVenueId = '';
let orgAEventId = '';
let orgADraftEventId = '';
let orgBEventId = '';
let orgAShowtimeId = '';
let orgBShowtimeId = '';

beforeAll(async () => {
  const orgAEmail = `m61-orga-${runId}@stagecraft.local`;
  const orgBEmail = `m61-orgb-${runId}@stagecraft.local`;
  const orgEmptyEmail = `m61-empty-${runId}@stagecraft.local`;
  const adminEmail = `m61-admin-${runId}@stagecraft.local`;
  const custEmail = `m61-cust-${runId}@stagecraft.local`;
  createdEmails.push(orgAEmail, orgBEmail, orgEmptyEmail, adminEmail, custEmail);

  await provisionOrganizerAccount({
    name: 'Organizer A M61',
    email: orgAEmail,
    password: 'OrgAPassword!123',
  });
  await provisionOrganizerAccount({
    name: 'Organizer B M61',
    email: orgBEmail,
    password: 'OrgBPassword!123',
  });
  await provisionOrganizerAccount({
    name: 'Organizer Empty M61',
    email: orgEmptyEmail,
    password: 'OrgEPassword!123',
  });

  const adminHash = await hashPassword('AdminPassword!123');
  await prisma.user.create({
    data: {
      name: 'Admin M61',
      email: adminEmail,
      passwordHash: adminHash,
      role: 'ADMIN',
    },
  });

  const custReg = await request(app)
    .post('/api/auth/register')
    .send({ name: 'Secret Customer Name', email: custEmail, password: 'CustPassword!123' });
  customerToken = custReg.body.accessToken as string;
  customerId = custReg.body.user.id as string;

  orgAToken = (
    await request(app)
      .post('/api/auth/login')
      .send({ email: orgAEmail, password: 'OrgAPassword!123' })
  ).body.accessToken as string;
  orgBToken = (
    await request(app)
      .post('/api/auth/login')
      .send({ email: orgBEmail, password: 'OrgBPassword!123' })
  ).body.accessToken as string;
  orgEmptyToken = (
    await request(app)
      .post('/api/auth/login')
      .send({ email: orgEmptyEmail, password: 'OrgEPassword!123' })
  ).body.accessToken as string;
  adminToken = (
    await request(app)
      .post('/api/auth/login')
      .send({ email: adminEmail, password: 'AdminPassword!123' })
  ).body.accessToken as string;

  // Venue A with 5 seats: 2 BOOKED, 1 active HELD, 1 expired HELD (-> AVAILABLE), 1 AVAILABLE
  const venueARes = await request(app)
    .post('/api/organizer/venues')
    .set('Authorization', `Bearer ${orgAToken}`)
    .send({ name: 'Hall Alpha', city: 'Bengaluru', address: '12 Residency Road, Bengaluru' });
  orgAVenueId = venueARes.body.venue.id as string;
  createdVenueIds.push(orgAVenueId);

  await request(app)
    .post(`/api/organizer/venues/${orgAVenueId}/seats`)
    .set('Authorization', `Bearer ${orgAToken}`)
    .send({
      sections: [
        {
          name: 'Orchestra',
          rows: ['A'],
          seatsPerRow: 5,
          accessibleSeats: [{ rowLabel: 'A', seatNumber: 1 }],
        },
      ],
    });

  // Venue B with 2 seats
  const venueBRes = await request(app)
    .post('/api/organizer/venues')
    .set('Authorization', `Bearer ${orgBToken}`)
    .send({ name: 'Hall Beta', city: 'Mumbai', address: '90 Kala Ghoda, Mumbai' });
  orgBVenueId = venueBRes.body.venue.id as string;
  createdVenueIds.push(orgBVenueId);

  await request(app)
    .post(`/api/organizer/venues/${orgBVenueId}/seats`)
    .set('Authorization', `Bearer ${orgBToken}`)
    .send({
      sections: [{ name: 'Main', rows: ['B'], seatsPerRow: 2, accessibleSeats: [] }],
    });

  // Event A (PUBLISHED) + Draft Event A + Event B (PUBLISHED)
  const eventARes = await request(app)
    .post('/api/organizer/events')
    .set('Authorization', `Bearer ${orgAToken}`)
    .send({
      venueId: orgAVenueId,
      title: 'Symphony Alpha',
      slug: `symphony-alpha-${runId}`,
      category: 'Classical',
      description: 'Evening orchestral performance for M6.1 testing.',
    });
  orgAEventId = eventARes.body.event.id as string;
  createdEventIds.push(orgAEventId);

  const eventADraftRes = await request(app)
    .post('/api/organizer/events')
    .set('Authorization', `Bearer ${orgAToken}`)
    .send({
      venueId: orgAVenueId,
      title: 'Draft Rehearsal Alpha',
      slug: `draft-rehearsal-${runId}`,
      category: 'Theatre',
      description: 'Draft event not yet published for M6.1 filtering tests.',
    });
  orgADraftEventId = eventADraftRes.body.event.id as string;
  createdEventIds.push(orgADraftEventId);

  const eventBRes = await request(app)
    .post('/api/organizer/events')
    .set('Authorization', `Bearer ${orgBToken}`)
    .send({
      venueId: orgBVenueId,
      title: 'Jazz Beta',
      slug: `jazz-beta-${runId}`,
      category: 'Jazz',
      description: 'Late night jazz quartet session for Organizer B.',
    });
  orgBEventId = eventBRes.body.event.id as string;
  createdEventIds.push(orgBEventId);

  const futureStart = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
  const showARes = await request(app)
    .post(`/api/organizer/events/${orgAEventId}/showtimes`)
    .set('Authorization', `Bearer ${orgAToken}`)
    .send({
      startsAt: futureStart,
      status: 'ON_SALE',
      sectionPrices: [{ section: 'Orchestra', priceMinor: 150000 }],
    });
  orgAShowtimeId = showARes.body.showtime.id as string;

  await request(app)
    .patch(`/api/organizer/events/${orgAEventId}/publish`)
    .set('Authorization', `Bearer ${orgAToken}`);

  const showBRes = await request(app)
    .post(`/api/organizer/events/${orgBEventId}/showtimes`)
    .set('Authorization', `Bearer ${orgBToken}`)
    .send({
      startsAt: futureStart,
      status: 'ON_SALE',
      sectionPrices: [{ section: 'Main', priceMinor: 200000 }],
    });
  orgBShowtimeId = showBRes.body.showtime.id as string;

  await request(app)
    .patch(`/api/organizer/events/${orgBEventId}/publish`)
    .set('Authorization', `Bearer ${orgBToken}`);

  // Seed deterministic booking & payment rows for Showtime A
  const showASeats = await prisma.showSeat.findMany({
    where: { showtimeId: orgAShowtimeId },
    include: { seat: true },
    orderBy: { seat: { seatNumber: 'asc' } },
  });

  const confirmedAt = new Date('2026-12-20T10:00:00.000Z');
  const futureHoldExpiry = new Date(Date.now() + 10 * 60 * 1000);
  const pastHoldExpiry = new Date(Date.now() - 10 * 60 * 1000);

  // 1) CONFIRMED booking for seats 1 & 2 (300000 paise) with 1 CAPTURED + 1 FAILED tx
  const confirmedBooking = await prisma.booking.create({
    data: {
      userId: customerId,
      showtimeId: orgAShowtimeId,
      status: 'CONFIRMED',
      totalMinor: 300000,
      currencyCode: 'INR',
      expiresAt: futureHoldExpiry,
      confirmedAt,
    },
  });
  await prisma.bookingItem.createMany({
    data: [
      { bookingId: confirmedBooking.id, showSeatId: showASeats[0].id, priceMinor: 150000, currencyCode: 'INR' },
      { bookingId: confirmedBooking.id, showSeatId: showASeats[1].id, priceMinor: 150000, currencyCode: 'INR' },
    ],
  });
  await prisma.showSeat.updateMany({
    where: { id: { in: [showASeats[0].id, showASeats[1].id] } },
    data: { status: 'BOOKED', currentBookingId: confirmedBooking.id, holdExpiresAt: null },
  });
  const attemptA = await prisma.paymentAttempt.create({
    data: {
      bookingId: confirmedBooking.id,
      provider: 'RAZORPAY',
      idempotencyKey: `idem-m61-a-${runId}`,
      providerOrderId: `order_m61_a_${runId}`,
      amountMinor: 300000,
      currencyCode: 'INR',
      status: 'ORDER_CREATED',
    },
  });
  await prisma.paymentTransaction.create({
    data: {
      paymentAttemptId: attemptA.id,
      providerPaymentId: `pay_m61_fail_${runId}`,
      amountMinor: 300000,
      currencyCode: 'INR',
      status: 'FAILED',
      failureCode: 'BAD_REQUEST',
      failureDescription: 'Declined',
      createdAt: new Date('2026-12-20T09:58:00.000Z'),
    },
  });
  await prisma.paymentTransaction.create({
    data: {
      paymentAttemptId: attemptA.id,
      providerPaymentId: `pay_m61_cap_${runId}`,
      amountMinor: 300000,
      currencyCode: 'INR',
      status: 'CAPTURED',
      capturedAt: confirmedAt,
      createdAt: new Date('2026-12-20T09:59:00.000Z'),
    },
  });

  // 2) Active PENDING_HOLD for seat 3 (150000 paise) with 1 AUTHORIZED tx
  const activeHold = await prisma.booking.create({
    data: {
      userId: customerId,
      showtimeId: orgAShowtimeId,
      status: 'PENDING_HOLD',
      totalMinor: 150000,
      currencyCode: 'INR',
      expiresAt: futureHoldExpiry,
    },
  });
  await prisma.bookingItem.create({
    data: { bookingId: activeHold.id, showSeatId: showASeats[2].id, priceMinor: 150000, currencyCode: 'INR' },
  });
  await prisma.showSeat.update({
    where: { id: showASeats[2].id },
    data: { status: 'HELD', currentBookingId: activeHold.id, holdExpiresAt: futureHoldExpiry },
  });
  const attemptHold = await prisma.paymentAttempt.create({
    data: {
      bookingId: activeHold.id,
      provider: 'RAZORPAY',
      idempotencyKey: `idem-m61-h-${runId}`,
      providerOrderId: `order_m61_h_${runId}`,
      amountMinor: 150000,
      currencyCode: 'INR',
      status: 'ORDER_CREATED',
    },
  });
  await prisma.paymentTransaction.create({
    data: {
      paymentAttemptId: attemptHold.id,
      providerPaymentId: `pay_m61_auth_${runId}`,
      amountMinor: 150000,
      currencyCode: 'INR',
      status: 'AUTHORIZED',
    },
  });

  // 3) Unswept expired HELD seat 4 (DB row still HELD, holdExpiresAt in the past -> must project as AVAILABLE)
  const expiredBooking = await prisma.booking.create({
    data: {
      userId: customerId,
      showtimeId: orgAShowtimeId,
      status: 'EXPIRED',
      totalMinor: 150000,
      currencyCode: 'INR',
      expiresAt: pastHoldExpiry,
    },
  });
  await prisma.bookingItem.create({
    data: { bookingId: expiredBooking.id, showSeatId: showASeats[3].id, priceMinor: 150000, currencyCode: 'INR' },
  });
  await prisma.showSeat.update({
    where: { id: showASeats[3].id },
    data: { status: 'HELD', currentBookingId: expiredBooking.id, holdExpiresAt: pastHoldExpiry },
  });

  // 4) CANCELLED booking (excluded from revenue)
  await prisma.booking.create({
    data: {
      userId: customerId,
      showtimeId: orgAShowtimeId,
      status: 'CANCELLED',
      totalMinor: 150000,
      currencyCode: 'INR',
      expiresAt: pastHoldExpiry,
    },
  });

  // Organizer B confirmed booking (200000 paise) for isolation + ADMIN aggregation tests
  const showBSeats = await prisma.showSeat.findMany({
    where: { showtimeId: orgBShowtimeId },
    orderBy: { id: 'asc' },
  });
  const bConfirmed = await prisma.booking.create({
    data: {
      userId: customerId,
      showtimeId: orgBShowtimeId,
      status: 'CONFIRMED',
      totalMinor: 200000,
      currencyCode: 'INR',
      expiresAt: futureHoldExpiry,
      confirmedAt,
    },
  });
  await prisma.bookingItem.create({
    data: { bookingId: bConfirmed.id, showSeatId: showBSeats[0].id, priceMinor: 200000, currencyCode: 'INR' },
  });
  await prisma.showSeat.update({
    where: { id: showBSeats[0].id },
    data: { status: 'BOOKED', currentBookingId: bConfirmed.id, holdExpiresAt: null },
  });
});

afterAll(async () => {
  if (createdEventIds.length > 0) {
    const bookings = await prisma.booking.findMany({
      where: { showtime: { eventId: { in: createdEventIds } } },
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
    await prisma.event.deleteMany({ where: { id: { in: createdEventIds } } });
  }

  if (createdVenueIds.length > 0) {
    await prisma.venue.deleteMany({ where: { id: { in: createdVenueIds } } });
  }

  if (createdEmails.length > 0) {
    await prisma.user.deleteMany({ where: { email: { in: createdEmails } } });
  }

  await disconnectPrisma();
});

describe('M6.1 — Organizer Backend Read, Monitor & Analytics APIs', () => {
  it('blocks CUSTOMER access on all 6 organizer read endpoints', async () => {
    const paths = [
      '/api/organizer/venues',
      `/api/organizer/venues/${orgAVenueId}`,
      '/api/organizer/events',
      `/api/organizer/events/${orgAEventId}/showtimes`,
      `/api/organizer/shows/${orgAShowtimeId}/monitor`,
      '/api/organizer/analytics',
    ];

    for (const path of paths) {
      const res = await request(app).get(path).set('Authorization', `Bearer ${customerToken}`);
      expect(res.status).toBe(403);
    }
  });

  it('returns empty collections and zeroed analytics (no NaN) for a new organizer', async () => {
    const venuesRes = await request(app)
      .get('/api/organizer/venues')
      .set('Authorization', `Bearer ${orgEmptyToken}`);
    expect(venuesRes.status).toBe(200);
    expect(venuesRes.body.venues).toEqual([]);

    const eventsRes = await request(app)
      .get('/api/organizer/events')
      .set('Authorization', `Bearer ${orgEmptyToken}`);
    expect(eventsRes.status).toBe(200);
    expect(eventsRes.body.events).toEqual([]);

    const analyticsRes = await request(app)
      .get('/api/organizer/analytics')
      .set('Authorization', `Bearer ${orgEmptyToken}`);
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.body).toEqual({
      scope: { eventId: null },
      totals: {
        totalBookings: 0,
        confirmedBookings: 0,
        pendingHoldBookings: 0,
        expiredBookings: 0,
        cancelledBookings: 0,
        confirmedRevenueMinor: 0,
        currencyCode: 'INR',
      },
      conversion: {
        confirmedRatePercent: 0,
        expiredRatePercent: 0,
        cancelledRatePercent: 0,
      },
      paymentTransactions: {
        capturedCount: 0,
        authorizedCount: 0,
        failedCount: 0,
      },
      eventPerformance: [],
      dailySeries: [],
    });
  });

  it('lists and fetches venues with seat/event counts and enforces ownership', async () => {
    const listA = await request(app)
      .get('/api/organizer/venues')
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(listA.status).toBe(200);
    expect(listA.body.venues).toHaveLength(1);
    expect(listA.body.venues[0]).toMatchObject({
      id: orgAVenueId,
      name: 'Hall Alpha',
      seatCount: 5,
      eventCount: 2,
    });

    const detailA = await request(app)
      .get(`/api/organizer/venues/${orgAVenueId}`)
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(detailA.status).toBe(200);
    expect(detailA.body.venue.seats).toHaveLength(5);
    expect(detailA.body.venue.seats[0].isAccessible).toBe(true);

    // Organizer B blocked from Organizer A's venue
    const cross = await request(app)
      .get(`/api/organizer/venues/${orgAVenueId}`)
      .set('Authorization', `Bearer ${orgBToken}`);
    expect(cross.status).toBe(403);

    // ADMIN allowed
    const adminDetail = await request(app)
      .get(`/api/organizer/venues/${orgAVenueId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminDetail.status).toBe(200);
    expect(adminDetail.body.venue.id).toBe(orgAVenueId);
  });

  it('lists organizer events with status filter and showtime seat summaries projecting expired holds as AVAILABLE', async () => {
    const allA = await request(app)
      .get('/api/organizer/events')
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(allA.status).toBe(200);
    expect(allA.body.events).toHaveLength(2);

    const draftOnly = await request(app)
      .get('/api/organizer/events?status=DRAFT')
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(draftOnly.status).toBe(200);
    expect(draftOnly.body.events).toHaveLength(1);
    expect(draftOnly.body.events[0].id).toBe(orgADraftEventId);

    const showtimesA = await request(app)
      .get(`/api/organizer/events/${orgAEventId}/showtimes`)
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(showtimesA.status).toBe(200);
    expect(showtimesA.body.showtimes).toHaveLength(1);
    expect(showtimesA.body.showtimes[0].seatSummary).toEqual({
      totalSeats: 5,
      availableSeats: 2, // seat 5 (AVAILABLE) + seat 4 (expired HELD projected as AVAILABLE)
      heldSeats: 1, // seat 3 (active future hold)
      bookedSeats: 2, // seats 1 & 2
      fillRatePercent: 40,
    });

    // Cross-organizer blocked
    const cross = await request(app)
      .get(`/api/organizer/events/${orgAEventId}/showtimes`)
      .set('Authorization', `Bearer ${orgBToken}`);
    expect(cross.status).toBe(403);
  });

  it('returns read-only showtime monitor with effective seat states, confirmed-only revenue, and no customer PII', async () => {
    const monitorRes = await request(app)
      .get(`/api/organizer/shows/${orgAShowtimeId}/monitor`)
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(monitorRes.status).toBe(200);
    expect(monitorRes.body.summary).toEqual({
      totalSeats: 5,
      availableSeats: 2,
      heldSeats: 1,
      bookedSeats: 2,
      fillRatePercent: 40,
      confirmedBookings: 1,
      confirmedRevenueMinor: 300000, // excludes PENDING_HOLD, EXPIRED, CANCELLED
      currencyCode: 'INR',
    });

    expect(monitorRes.body.seats).toHaveLength(5);
    expect(monitorRes.body.recentBookings).toHaveLength(4);

    // Ensure no customer PII leaked in booking ledger
    const serialized = JSON.stringify(monitorRes.body);
    expect(serialized).not.toContain('Secret Customer Name');
    expect(serialized).not.toContain(`m61-cust-${runId}@stagecraft.local`);
    expect(serialized).not.toContain('passwordHash');

    const confirmedLedger = monitorRes.body.recentBookings.find(
      (b: { status: string }) => b.status === 'CONFIRMED',
    );
    expect(confirmedLedger.latestPaymentStatus).toBe('CAPTURED');
    expect(confirmedLedger.itemCount).toBe(2);

    const holdLedger = monitorRes.body.recentBookings.find(
      (b: { status: string }) => b.status === 'PENDING_HOLD',
    );
    expect(holdLedger.latestPaymentStatus).toBe('AUTHORIZED');
    expect(holdLedger.expiresAt).not.toBeNull();

    // Expired DB row remains HELD in Postgres (endpoint is strictly read-only)
    const expiredSeat = await prisma.showSeat.findFirst({
      where: { showtimeId: orgAShowtimeId, seat: { seatNumber: '4' } },
    });
    expect(expiredSeat?.status).toBe('HELD');

    // Cross-organizer blocked; ADMIN allowed
    const cross = await request(app)
      .get(`/api/organizer/shows/${orgAShowtimeId}/monitor`)
      .set('Authorization', `Bearer ${orgBToken}`);
    expect(cross.status).toBe(403);

    const adminMonitor = await request(app)
      .get(`/api/organizer/shows/${orgAShowtimeId}/monitor`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminMonitor.status).toBe(200);
  });

  it('computes accurate organizer analytics, payment tx counts, daily series, and ADMIN visibility', async () => {
    const analyticsA = await request(app)
      .get('/api/organizer/analytics')
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(analyticsA.status).toBe(200);
    expect(analyticsA.body.totals).toEqual({
      totalBookings: 4,
      confirmedBookings: 1,
      pendingHoldBookings: 1,
      expiredBookings: 1,
      cancelledBookings: 1,
      confirmedRevenueMinor: 300000,
      currencyCode: 'INR',
    });
    expect(analyticsA.body.conversion).toEqual({
      confirmedRatePercent: 25,
      expiredRatePercent: 25,
      cancelledRatePercent: 25,
    });
    expect(analyticsA.body.paymentTransactions).toEqual({
      capturedCount: 1,
      authorizedCount: 1,
      failedCount: 1,
    });
    expect(analyticsA.body.dailySeries).toEqual([
      {
        date: '2026-12-20',
        confirmedBookings: 1,
        confirmedRevenueMinor: 300000,
      },
    ]);
    expect(analyticsA.body.eventPerformance).toHaveLength(2);
    expect(analyticsA.body.eventPerformance[0]).toMatchObject({
      eventId: orgAEventId,
      totalSeats: 5,
      bookedSeats: 2,
      fillRatePercent: 40,
      confirmedBookings: 1,
      confirmedRevenueMinor: 300000,
    });

    // Scoped to Organizer A event -> cross-organizer rejected
    const crossEvent = await request(app)
      .get(`/api/organizer/analytics?eventId=${orgAEventId}`)
      .set('Authorization', `Bearer ${orgBToken}`);
    expect(crossEvent.status).toBe(403);

    // ADMIN scoped to Organizer A event gets Organizer A's exact revenue
    const adminScoped = await request(app)
      .get(`/api/organizer/analytics?eventId=${orgAEventId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminScoped.status).toBe(200);
    expect(adminScoped.body.totals.confirmedRevenueMinor).toBe(300000);

    // ADMIN global includes at least both Organizer A and Organizer B events
    const adminGlobal = await request(app)
      .get('/api/organizer/analytics')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminGlobal.status).toBe(200);
    expect(adminGlobal.body.totals.confirmedRevenueMinor).toBeGreaterThanOrEqual(500000);
  });

  it('returns 400 for invalid UUIDs and 404 for nonexistent resource IDs', async () => {
    expect(
      (await request(app).get('/api/organizer/venues/not-a-uuid').set('Authorization', `Bearer ${orgAToken}`)).status,
    ).toBe(400);
    expect(
      (await request(app).get(`/api/organizer/venues/${NONEXISTENT_UUID}`).set('Authorization', `Bearer ${orgAToken}`)).status,
    ).toBe(404);
    expect(
      (await request(app).get('/api/organizer/events/not-a-uuid/showtimes').set('Authorization', `Bearer ${orgAToken}`)).status,
    ).toBe(400);
    expect(
      (await request(app).get(`/api/organizer/events/${NONEXISTENT_UUID}/showtimes`).set('Authorization', `Bearer ${orgAToken}`)).status,
    ).toBe(404);
    expect(
      (await request(app).get('/api/organizer/shows/not-a-uuid/monitor').set('Authorization', `Bearer ${orgAToken}`)).status,
    ).toBe(400);
    expect(
      (await request(app).get(`/api/organizer/shows/${NONEXISTENT_UUID}/monitor`).set('Authorization', `Bearer ${orgAToken}`)).status,
    ).toBe(404);
    expect(
      (await request(app).get('/api/organizer/analytics?eventId=not-a-uuid').set('Authorization', `Bearer ${orgAToken}`)).status,
    ).toBe(400);
    expect(
      (await request(app).get(`/api/organizer/analytics?eventId=${NONEXISTENT_UUID}`).set('Authorization', `Bearer ${orgAToken}`)).status,
    ).toBe(404);
    expect(
      (await request(app).get('/api/organizer/events?status=INVALID').set('Authorization', `Bearer ${orgAToken}`)).status,
    ).toBe(400);
  });

  // Verify the runId variable isn't shadowed and cleanup runs deterministically
  it('keeps Organizer B analytics isolated from Organizer A', async () => {
    const analyticsB = await request(app)
      .get('/api/organizer/analytics')
      .set('Authorization', `Bearer ${orgBToken}`);
    expect(analyticsB.status).toBe(200);
    expect(analyticsB.body.totals).toEqual({
      totalBookings: 1,
      confirmedBookings: 1,
      pendingHoldBookings: 0,
      expiredBookings: 0,
      cancelledBookings: 0,
      confirmedRevenueMinor: 200000,
      currencyCode: 'INR',
    });
    expect(analyticsB.body.eventPerformance).toHaveLength(1);
    expect(analyticsB.body.eventPerformance[0].eventId).toBe(orgBEventId);
    // Avoid unused warning
    expect(crypto.randomUUID().length).toBeGreaterThan(0);
  });
});
