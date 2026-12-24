import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';

const app = createApp();
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let organizerId = '';
let organizerToken = '';
let customerAId = '';
let customerAToken = '';
let customerBId = '';
let customerBToken = '';
let venueId = '';
let showtimeId = '';
let seatIds: string[] = [];

function makeKey(label: string): string {
  return `m3-lc-${label}-${runId}-${crypto.randomUUID()}`;
}

async function createHold(token: string, targetSeatIds: string[]) {
  const res = await request(app)
    .post(`/api/shows/${showtimeId}/holds`)
    .set('Authorization', `Bearer ${token}`)
    .set('Idempotency-Key', makeKey('hold'))
    .send({ seatIds: targetSeatIds });
  expect(res.status).toBe(201);
  return res.body.booking as { id: string; totalMinor: number };
}

beforeAll(async () => {
  const orgPassword = 'LifecycleOrg!123';
  const orgHash = await hashPassword(orgPassword);
  const organizer = await prisma.user.create({
    data: {
      name: 'Lifecycle Organizer',
      email: `m3-lc-org-${runId}@stagecraft.local`,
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
      name: 'Customer Alpha',
      email: `m3-lc-a-${runId}@stagecraft.local`,
      password: 'CustAlphaPassword!123',
    });
  customerAId = regA.body.user.id as string;
  customerAToken = regA.body.accessToken as string;

  const regB = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Customer Beta',
      email: `m3-lc-b-${runId}@stagecraft.local`,
      password: 'CustBetaPassword!123',
    });
  customerBId = regB.body.user.id as string;
  customerBToken = regB.body.accessToken as string;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Lifecycle Hall ${runId}`,
      city: 'Bengaluru',
      address: '1 MG Road, Bengaluru',
    },
  });
  venueId = venue.id;

  const seats = await Promise.all(
    Array.from({ length: 8 }, (_, idx) =>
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
      slug: `lifecycle-event-${runId}`,
      title: 'Lifecycle Symphony',
      category: 'Classical & Jazz',
      description: 'Tests hold release, ownership, RBAC, and booking reads.',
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
  const userIds = [organizerId, customerAId, customerBId].filter(Boolean);
  if (userIds.length > 0) {
    await prisma.idempotencyKey.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  await disconnectPrisma();
});

describe('Booking Lifecycle — Release, Ownership, RBAC & Real Payment DTO', () => {
  it('simulated POST /api/bookings/:bookingId/confirm route is removed', async () => {
    const hold = await createHold(customerAToken, [seatIds[0]]);

    const res = await request(app)
      .post(`/api/bookings/${hold.id}/confirm`)
      .set('Authorization', `Bearer ${customerAToken}`)
      .set('Idempotency-Key', makeKey('removed-confirm'))
      .send({ simulatedOutcome: 'SUCCESS' });

    expect(res.status).toBe(404);
  });

  it('confirmed booking cannot be released or cancelled via DELETE /hold', async () => {
    const hold = await createHold(customerAToken, [seatIds[1]]);

    await prisma.booking.update({
      where: { id: hold.id },
      data: { status: 'CONFIRMED', confirmedAt: new Date() },
    });
    await prisma.showSeat.update({
      where: { showtimeId_seatId: { showtimeId, seatId: seatIds[1] } },
      data: { status: 'BOOKED', holdExpiresAt: null },
    });

    const cancelConfirmed = await request(app)
      .delete(`/api/bookings/${hold.id}/hold`)
      .set('Authorization', `Bearer ${customerAToken}`);

    expect(cancelConfirmed.status).toBe(409);
    expect(cancelConfirmed.body.error).toBe('CONFIRMED_BOOKING_IMMUTABLE');
  });

  it('releasing a stale hold does not release seats reclaimed by a newer owner', async () => {
    const staleHold = await createHold(customerAToken, [seatIds[2]]);
    const past = new Date(Date.now() - 10_000);
    await prisma.booking.update({
      where: { id: staleHold.id },
      data: { expiresAt: past },
    });
    await prisma.showSeat.update({
      where: { showtimeId_seatId: { showtimeId, seatId: seatIds[2] } },
      data: { holdExpiresAt: past },
    });

    const newerHold = await createHold(customerBToken, [seatIds[2]]);

    const staleRelease = await request(app)
      .delete(`/api/bookings/${staleHold.id}/hold`)
      .set('Authorization', `Bearer ${customerAToken}`);
    expect(staleRelease.status).toBe(200);
    expect(staleRelease.body.booking.status).toBe('EXPIRED');
    expect(staleRelease.body.releasedSeatCount).toBe(0);

    const seatAfterStaleRelease = await prisma.showSeat.findFirst({
      where: { showtimeId, seatId: seatIds[2] },
    });
    expect(seatAfterStaleRelease!.status).toBe('HELD');
    expect(seatAfterStaleRelease!.currentBookingId).toBe(newerHold.id);
  });

  it('release transitions active hold to CANCELLED, frees seats, is idempotent, and marks expired holds EXPIRED', async () => {
    const hold = await createHold(customerAToken, [seatIds[3]]);

    const rel1 = await request(app)
      .delete(`/api/bookings/${hold.id}/hold`)
      .set('Authorization', `Bearer ${customerAToken}`);
    expect(rel1.status).toBe(200);
    expect(rel1.body.booking.status).toBe('CANCELLED');
    expect(rel1.body.releasedSeatCount).toBe(1);

    const seat = await prisma.showSeat.findFirst({
      where: { showtimeId, seatId: seatIds[3] },
    });
    expect(seat!.status).toBe('AVAILABLE');
    expect(seat!.currentBookingId).toBeNull();
    expect(seat!.holdExpiresAt).toBeNull();

    // Booking items preserved for audit history
    expect(await prisma.bookingItem.count({ where: { bookingId: hold.id } })).toBe(1);

    // Repeated release is safe and idempotent
    const rel2 = await request(app)
      .delete(`/api/bookings/${hold.id}/hold`)
      .set('Authorization', `Bearer ${customerAToken}`);
    expect(rel2.status).toBe(200);
    expect(rel2.body.booking.status).toBe('CANCELLED');
    expect(rel2.body.releasedSeatCount).toBe(0);

    // Expired hold released -> marked EXPIRED
    const expHold = await createHold(customerAToken, [seatIds[4]]);
    const past = new Date(Date.now() - 10_000);
    await prisma.booking.update({
      where: { id: expHold.id },
      data: { expiresAt: past },
    });
    const relExp = await request(app)
      .delete(`/api/bookings/${expHold.id}/hold`)
      .set('Authorization', `Bearer ${customerAToken}`);
    expect(relExp.status).toBe(200);
    expect(relExp.body.booking.status).toBe('EXPIRED');
  });

  it('enforces booking ownership/RBAC and returns real payment attempt DTO without simulatedOutcome', async () => {
    const hold = await createHold(customerAToken, [seatIds[5]]);

    const attempt = await prisma.paymentAttempt.create({
      data: {
        bookingId: hold.id,
        idempotencyKey: makeKey('pay-dto'),
        providerOrderId: `order_${runId}_dto`,
        amountMinor: hold.totalMinor,
        currencyCode: 'INR',
        status: 'ORDER_CREATED',
      },
    });

    // Unauthenticated (401) and ORGANIZER (403)
    expect((await request(app).get('/api/bookings/me')).status).toBe(401);
    expect(
      (await request(app).get('/api/bookings/me').set('Authorization', `Bearer ${organizerToken}`))
        .status,
    ).toBe(403);

    // Customer B cannot read or release Customer A's booking
    expect(
      (
        await request(app)
          .get(`/api/bookings/${hold.id}`)
          .set('Authorization', `Bearer ${customerBToken}`)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .delete(`/api/bookings/${hold.id}/hold`)
          .set('Authorization', `Bearer ${customerBToken}`)
      ).status,
    ).toBe(403);

    // GET /me & GET /:bookingId return safe data without mutating state
    const listRes = await request(app)
      .get('/api/bookings/me?page=1&limit=10')
      .set('Authorization', `Bearer ${customerAToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.bookings.some((b: { id: string }) => b.id === hold.id)).toBe(true);

    const detailRes = await request(app)
      .get(`/api/bookings/${hold.id}`)
      .set('Authorization', `Bearer ${customerAToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.booking.id).toBe(hold.id);
    expect(detailRes.body.booking.items).toHaveLength(1);
    expect(detailRes.body.booking.userId).toBeUndefined();
    expect(detailRes.body.booking.paymentAttempts).toHaveLength(1);
    expect(detailRes.body.booking.paymentAttempts[0]).toMatchObject({
      id: attempt.id,
      provider: 'RAZORPAY',
      providerOrderId: `order_${runId}_dto`,
      amountMinor: hold.totalMinor,
      currencyCode: 'INR',
      status: 'ORDER_CREATED',
      failureCode: null,
      failureDescription: null,
      transactions: [],
    });
    expect(detailRes.body.booking.paymentAttempts[0].providerPaymentId).toBeUndefined();
    expect(detailRes.body.booking.paymentAttempts[0].capturedAt).toBeUndefined();
    expect(detailRes.body.booking.paymentAttempts[0].simulatedOutcome).toBeUndefined();

    const dbAfterGet = await prisma.booking.findUnique({ where: { id: hold.id } });
    expect(dbAfterGet!.status).toBe('PENDING_HOLD');
  });
});
