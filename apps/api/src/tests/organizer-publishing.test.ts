import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';
import { provisionOrganizerAccount } from '../modules/auth/provision-organizer.js';

const app = createApp();
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let orgAToken = '';
let orgAId = '';
let orgBToken = '';
let adminToken = '';
let adminId = '';
let customerToken = '';

const createdEmails: string[] = [];

beforeAll(async () => {
  const orgAEmail = `m2c2-orga-${runId}@stagecraft.local`;
  const orgBEmail = `m2c2-orgb-${runId}@stagecraft.local`;
  const adminEmail = `m2c2-admin-${runId}@stagecraft.local`;
  const custEmail = `m2c2-cust-${runId}@stagecraft.local`;
  createdEmails.push(orgAEmail, orgBEmail, adminEmail, custEmail);

  const orgA = await provisionOrganizerAccount({
    name: 'Organizer A',
    email: orgAEmail,
    password: 'OrgAPassword!123',
  });
  orgAId = orgA.user.id;

  const orgB = await provisionOrganizerAccount({
    name: 'Organizer B',
    email: orgBEmail,
    password: 'OrgBPassword!123',
  });
  void orgB;

  const adminHash = await hashPassword('AdminPassword!123');
  const admin = await prisma.user.create({
    data: {
      name: 'Platform Admin',
      email: adminEmail,
      passwordHash: adminHash,
      role: 'ADMIN',
    },
  });
  adminId = admin.id;

  const custReg = await request(app)
    .post('/api/auth/register')
    .send({ name: 'Customer M2C2', email: custEmail, password: 'CustPassword!123' });
  customerToken = custReg.body.accessToken as string;

  const loginA = await request(app)
    .post('/api/auth/login')
    .send({ email: orgAEmail, password: 'OrgAPassword!123' });
  orgAToken = loginA.body.accessToken as string;

  const loginB = await request(app)
    .post('/api/auth/login')
    .send({ email: orgBEmail, password: 'OrgBPassword!123' });
  orgBToken = loginB.body.accessToken as string;

  const loginAdmin = await request(app)
    .post('/api/auth/login')
    .send({ email: adminEmail, password: 'AdminPassword!123' });
  adminToken = loginAdmin.body.accessToken as string;
});

afterAll(async () => {
  const users = await prisma.user.findMany({
    where: { email: { in: createdEmails } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);
  if (userIds.length > 0) {
    await prisma.event.deleteMany({ where: { organizerId: { in: userIds } } });
    await prisma.venue.deleteMany({ where: { organizerId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  await disconnectPrisma();
});

describe('Milestone 2C2 — Organizer Publishing APIs', () => {
  it('rejects unauthenticated (401) and CUSTOMER (403) on organizer publishing endpoints', async () => {
    const fakeId = '00000000-0000-0000-0000-000000000001';

    expect((await request(app).post('/api/organizer/venues').send({})).status).toBe(401);
    expect(
      (
        await request(app)
          .post('/api/organizer/venues')
          .set('Authorization', `Bearer ${customerToken}`)
          .send({ name: 'Hall', city: 'Mumbai', address: '123 Road Street' })
      ).status,
    ).toBe(403);

    expect(
      (
        await request(app)
          .post(`/api/organizer/venues/${fakeId}/seats`)
          .set('Authorization', `Bearer ${customerToken}`)
          .send({})
      ).status,
    ).toBe(403);

    expect(
      (
        await request(app)
          .post('/api/organizer/events')
          .set('Authorization', `Bearer ${customerToken}`)
          .send({})
      ).status,
    ).toBe(403);

    expect(
      (
        await request(app)
          .post(`/api/organizer/events/${fakeId}/showtimes`)
          .set('Authorization', `Bearer ${customerToken}`)
          .send({})
      ).status,
    ).toBe(403);

    expect(
      (
        await request(app)
          .patch(`/api/organizer/events/${fakeId}/publish`)
          .set('Authorization', `Bearer ${customerToken}`)
      ).status,
    ).toBe(403);
  });

  it('completes full organizer publishing pipeline and exposes published event via M2C1 discovery APIs', async () => {
    // 1. Create venue (attempting organizerId spoof in body is ignored)
    const venueRes = await request(app)
      .post('/api/organizer/venues')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        name: `Prithvi Stage ${runId}`,
        city: `Mumbai-${runId}`,
        address: 'Janki Kutir, Juhu, Mumbai 400049',
        organizerId: adminId,
      });

    expect(venueRes.status).toBe(201);
    expect(venueRes.body.venue.organizerId).toBe(orgAId);
    const venueId = venueRes.body.venue.id as string;

    // 2. Generate parametric seats (row 'A' repeats across two sections cleanly)
    const seatsRes = await request(app)
      .post(`/api/organizer/venues/${venueId}/seats`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        sections: [
          {
            name: 'Orchestra',
            rows: ['A', 'B'],
            seatsPerRow: 4,
            aisleAfterSeat: 2,
            accessibleSeats: [{ rowLabel: 'B', seatNumber: 1 }],
          },
          {
            name: 'Balcony',
            rows: ['A'],
            seatsPerRow: 4,
            accessibleSeats: [{ rowLabel: 'A', seatNumber: 4 }],
          },
        ],
      });

    expect(seatsRes.status).toBe(201);
    expect(seatsRes.body.createdCount).toBe(12);
    expect(seatsRes.body.sections).toHaveLength(2);

    const dbSeats = await prisma.seat.findMany({ where: { venueId } });
    expect(dbSeats).toHaveLength(12);
    const accessibleSeats = dbSeats.filter((s) => s.isAccessible);
    expect(accessibleSeats).toHaveLength(2);

    // 3. Create draft event (invisible in M2C1 public discovery)
    const slug = `midnight-ragas-${runId}`;
    const eventRes = await request(app)
      .post('/api/organizer/events')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        venueId,
        title: 'Midnight Ragas Live',
        slug,
        category: 'Classical & Jazz',
        description: 'An acoustic evening of chamber ragas at Prithvi Stage.',
      });

    expect(eventRes.status).toBe(201);
    expect(eventRes.body.event.status).toBe('DRAFT');
    const eventId = eventRes.body.event.id as string;

    const beforePublishPublic = await request(app).get(`/api/events/${slug}`);
    expect(beforePublishPublic.status).toBe(404);

    // Cannot publish before creating an upcoming showtime with complete ShowSeat inventory
    const prematurePublish = await request(app)
      .patch(`/api/organizer/events/${eventId}/publish`)
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(prematurePublish.status).toBe(400);
    expect(prematurePublish.body.error).toBe('EVENT_NOT_READY');

    // 4. Create showtime + ShowSeat inventory (fixed 300s hold duration)
    const futureIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const showRes = await request(app)
      .post(`/api/organizer/events/${eventId}/showtimes`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        startsAt: futureIso,
        status: 'ON_SALE',
        holdDurationSeconds: 999, // ignored; fixed 300s enforced
        sectionPrices: [
          { section: 'Orchestra', priceMinor: 250000 },
          { section: 'Balcony', priceMinor: 120000 },
        ],
      });

    expect(showRes.status).toBe(201);
    expect(showRes.body.showtime).toMatchObject({
      eventId,
      holdDurationSeconds: 300,
      status: 'ON_SALE',
      seatCount: 12,
      currencyCode: 'INR',
    });

    const showSeatsCount = await prisma.showSeat.count({
      where: { showtimeId: showRes.body.showtime.id },
    });
    expect(showSeatsCount).toBe(12);

    // 5. Publish event (and verify idempotency on second publish call)
    const pub1 = await request(app)
      .patch(`/api/organizer/events/${eventId}/publish`)
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(pub1.status).toBe(200);
    expect(pub1.body.event.status).toBe('PUBLISHED');

    const pub2 = await request(app)
      .patch(`/api/organizer/events/${eventId}/publish`)
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(pub2.status).toBe(200);
    expect(pub2.body.event).toEqual(pub1.body.event);

    // 6. Verify visible in M2C1 public discovery & detail endpoints
    const publicDetail = await request(app).get(`/api/events/${slug}`);
    expect(publicDetail.status).toBe(200);
    expect(publicDetail.body.event.showtimes[0]).toMatchObject({
      minPriceMinor: 120000,
      maxPriceMinor: 250000,
      currencyCode: 'INR',
    });

    const publicList = await request(app).get(`/api/events?city=Mumbai-${runId}`);
    expect(publicList.status).toBe(200);
    expect((publicList.body.events as Array<{ slug: string }>).some((e) => e.slug === slug)).toBe(
      true,
    );
  });

  it('enforces organizer ownership and allows ADMIN cross-organizer management with admin organizerId on creation', async () => {
    const venueRes = await request(app)
      .post('/api/organizer/venues')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        name: `Owned Hall ${runId}`,
        city: 'Bengaluru',
        address: 'JP Nagar 2nd Phase, Bengaluru',
      });
    const venueId = venueRes.body.venue.id as string;

    // Organizer B cannot add seats or create events on Organizer A's venue
    const bSeats = await request(app)
      .post(`/api/organizer/venues/${venueId}/seats`)
      .set('Authorization', `Bearer ${orgBToken}`)
      .send({
        sections: [{ name: 'Main', rows: ['A'], seatsPerRow: 2 }],
      });
    expect(bSeats.status).toBe(403);

    const bEvent = await request(app)
      .post('/api/organizer/events')
      .set('Authorization', `Bearer ${orgBToken}`)
      .send({
        venueId,
        title: 'Unauthorized Event',
        category: 'Theater',
        description: 'Should be blocked by ownership check.',
      });
    expect(bEvent.status).toBe(403);

    // ADMIN can add seats to Organizer A's venue
    const adminSeats = await request(app)
      .post(`/api/organizer/venues/${venueId}/seats`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        sections: [{ name: 'Main', rows: ['A'], seatsPerRow: 2 }],
      });
    expect(adminSeats.status).toBe(201);

    // When ADMIN creates a venue, organizerId is assigned to the ADMIN
    const adminVenue = await request(app)
      .post('/api/organizer/venues')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: `Admin Hall ${runId}`,
        city: 'New Delhi',
        address: 'Mandi House, New Delhi',
      });
    expect(adminVenue.status).toBe(201);
    expect(adminVenue.body.venue.organizerId).toBe(adminId);
  });

  it('validates layout invariants, rolls back failed showtime creation cleanly, and blocks archived publish', async () => {
    const venueRes = await request(app)
      .post('/api/organizer/venues')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        name: `Validation Hall ${runId}`,
        city: 'Kolkata',
        address: '11 Pretoria Street, Kolkata',
      });
    const venueId = venueRes.body.venue.id as string;

    // Duplicate section name rejected
    const dupSection = await request(app)
      .post(`/api/organizer/venues/${venueId}/seats`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        sections: [
          { name: 'Main', rows: ['A'], seatsPerRow: 2 },
          { name: 'main', rows: ['B'], seatsPerRow: 2 },
        ],
      });
    expect(dupSection.status).toBe(400);

    // Duplicate row within section rejected
    const dupRow = await request(app)
      .post(`/api/organizer/venues/${venueId}/seats`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        sections: [{ name: 'Main', rows: ['A', 'a'], seatsPerRow: 2 }],
      });
    expect(dupRow.status).toBe(400);

    // Invalid accessible seat reference rejected
    const badAccessible = await request(app)
      .post(`/api/organizer/venues/${venueId}/seats`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        sections: [
          {
            name: 'Main',
            rows: ['A'],
            seatsPerRow: 2,
            accessibleSeats: [{ rowLabel: 'A', seatNumber: 9 }],
          },
        ],
      });
    expect(badAccessible.status).toBe(400);

    // Create draft event before venue has seats -> showtime creation fails with 400 VENUE_HAS_NO_SEATS
    const evtRes = await request(app)
      .post('/api/organizer/events')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        venueId,
        title: `Validation Play ${runId}`,
        slug: `validation-play-${runId}`,
        category: 'Theater',
        description: 'Testing validation and transaction atomicity.',
      });
    const eventId = evtRes.body.event.id as string;

    const noSeatsShow = await request(app)
      .post(`/api/organizer/events/${eventId}/showtimes`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        sectionPrices: [{ section: 'Main', priceMinor: 100000 }],
      });
    expect(noSeatsShow.status).toBe(400);
    expect(noSeatsShow.body.error).toBe('VENUE_HAS_NO_SEATS');

    // Generate valid seats
    const validSeats = await request(app)
      .post(`/api/organizer/venues/${venueId}/seats`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        sections: [
          { name: 'Orchestra', rows: ['A'], seatsPerRow: 2 },
          { name: 'Balcony', rows: ['A'], seatsPerRow: 2 },
        ],
      });
    expect(validSeats.status).toBe(201);

    // Regenerating seats on populated venue returns 409
    const regenSeats = await request(app)
      .post(`/api/organizer/venues/${venueId}/seats`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        sections: [{ name: 'Other', rows: ['A'], seatsPerRow: 2 }],
      });
    expect(regenSeats.status).toBe(409);

    // Missing price for Balcony section -> atomic rollback leaves 0 orphan showtimes!
    const missingPriceShow = await request(app)
      .post(`/api/organizer/events/${eventId}/showtimes`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        sectionPrices: [{ section: 'Orchestra', priceMinor: 150000 }],
      });
    expect(missingPriceShow.status).toBe(400);
    expect(missingPriceShow.body.error).toBe('MISSING_SECTION_PRICE');

    const orphanShowtimes = await prisma.showtime.count({ where: { eventId } });
    expect(orphanShowtimes).toBe(0);

    // Unknown section in sectionPrices rejected cleanly (0 orphan showtimes)
    const unknownSectionShow = await request(app)
      .post(`/api/organizer/events/${eventId}/showtimes`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        sectionPrices: [
          { section: 'Orchestra', priceMinor: 150000 },
          { section: 'Balcony', priceMinor: 100000 },
          { section: 'NonExistentVIP', priceMinor: 500000 },
        ],
      });
    expect(unknownSectionShow.status).toBe(400);
    expect(unknownSectionShow.body.error).toBe('UNKNOWN_SECTION_PRICE');
    expect(await prisma.showtime.count({ where: { eventId } })).toBe(0);

    // Past startsAt and negative price rejected
    const pastShow = await request(app)
      .post(`/api/organizer/events/${eventId}/showtimes`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        sectionPrices: [
          { section: 'Orchestra', priceMinor: 150000 },
          { section: 'Balcony', priceMinor: 100000 },
        ],
      });
    expect(pastShow.status).toBe(400);

    const negPriceShow = await request(app)
      .post(`/api/organizer/events/${eventId}/showtimes`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        sectionPrices: [
          { section: 'Orchestra', priceMinor: -100 },
          { section: 'Balcony', priceMinor: 100000 },
        ],
      });
    expect(negPriceShow.status).toBe(400);

    // Incomplete ShowSeat inventory (e.g. 1 seat missing) blocks publishing
    const validShow = await request(app)
      .post(`/api/organizer/events/${eventId}/showtimes`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        sectionPrices: [
          { section: 'Orchestra', priceMinor: 150000 },
          { section: 'Balcony', priceMinor: 100000 },
        ],
      });
    expect(validShow.status).toBe(201);

    const oneShowSeat = await prisma.showSeat.findFirst({
      where: { showtimeId: validShow.body.showtime.id },
      select: { id: true },
    });
    await prisma.showSeat.delete({ where: { id: oneShowSeat!.id } });

    const incompletePub = await request(app)
      .patch(`/api/organizer/events/${eventId}/publish`)
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(incompletePub.status).toBe(400);
    expect(incompletePub.body.error).toBe('EVENT_NOT_READY');

    // Archived event cannot be published (409 INVALID_STATE_TRANSITION)
    await prisma.event.update({
      where: { id: eventId },
      data: { status: 'ARCHIVED' },
    });
    const archivedPub = await request(app)
      .patch(`/api/organizer/events/${eventId}/publish`)
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(archivedPub.status).toBe(409);
    expect(archivedPub.body.error).toBe('INVALID_STATE_TRANSITION');
  });

  it('rejects publishing with 400 EVENT_NOT_READY when ShowSeat count matches but a seat belongs to another venue', async () => {
    // Create Venue A and Venue B, each with physical seats
    const venueARes = await request(app)
      .post('/api/organizer/venues')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        name: `Venue A ${runId}`,
        city: 'Mumbai',
        address: '101 Marine Drive, Mumbai',
      });
    const venueAId = venueARes.body.venue.id as string;

    const venueBRes = await request(app)
      .post('/api/organizer/venues')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        name: `Venue B ${runId}`,
        city: 'Mumbai',
        address: '202 Colaba Causeway, Mumbai',
      });
    const venueBId = venueBRes.body.venue.id as string;

    await request(app)
      .post(`/api/organizer/venues/${venueAId}/seats`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({ sections: [{ name: 'Main', rows: ['A'], seatsPerRow: 2 }] });

    await request(app)
      .post(`/api/organizer/venues/${venueBId}/seats`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({ sections: [{ name: 'Main', rows: ['A'], seatsPerRow: 1 }] });

    const venueBSeat = await prisma.seat.findFirst({
      where: { venueId: venueBId },
      select: { id: true },
    });

    // Create event and showtime for Venue A
    const evtRes = await request(app)
      .post('/api/organizer/events')
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        venueId: venueAId,
        title: `Cross Venue Test ${runId}`,
        slug: `cross-venue-${runId}`,
        category: 'Theater',
        description: 'Verifies set equality between Venue A seats and ShowSeats.',
      });
    const eventId = evtRes.body.event.id as string;

    const showRes = await request(app)
      .post(`/api/organizer/events/${eventId}/showtimes`)
      .set('Authorization', `Bearer ${orgAToken}`)
      .send({
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        sectionPrices: [{ section: 'Main', priceMinor: 150000 }],
      });
    expect(showRes.status).toBe(201);
    const showtimeId = showRes.body.showtime.id as string;

    // Remove 1 ShowSeat from Venue A and insert 1 referencing Venue B's seat (total count stays 2)
    const venueAShowSeat = await prisma.showSeat.findFirst({
      where: { showtimeId },
      select: { id: true },
    });
    await prisma.showSeat.delete({ where: { id: venueAShowSeat!.id } });
    await prisma.showSeat.create({
      data: {
        showtimeId,
        seatId: venueBSeat!.id,
        priceMinor: 150000,
        currencyCode: 'INR',
        status: 'AVAILABLE',
      },
    });

    expect(await prisma.showSeat.count({ where: { showtimeId } })).toBe(2);

    const pubRes = await request(app)
      .patch(`/api/organizer/events/${eventId}/publish`)
      .set('Authorization', `Bearer ${orgAToken}`);
    expect(pubRes.status).toBe(400);
    expect(pubRes.body.error).toBe('EVENT_NOT_READY');
  });
});
