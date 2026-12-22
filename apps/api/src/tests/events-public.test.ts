import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';

const app = createApp();
const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let organizerId = '';
let venueId = '';
let publishedSlug1 = '';
let publishedSlug2 = '';
let publishedSlug3 = '';
let draftSlug = '';
let archivedSlug = '';

beforeAll(async () => {
  const passwordHash = await hashPassword('EventsTestOrg!123');
  const organizer = await prisma.user.create({
    data: {
      name: 'M2C1 Test Organizer',
      email: `m2c1-org-${runId}@stagecraft.local`,
      passwordHash,
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Royal Opera House ${runId}`,
      city: `Mumbai-${runId}`,
      address: 'Mama Parmanand Marg, Mumbai',
      layoutMetadata: { internalNote: 'secret-layout-config' },
    },
  });
  venueId = venue.id;

  const seatA = await prisma.seat.create({
    data: {
      venueId,
      section: 'Orchestra',
      rowLabel: 'A',
      seatNumber: '1',
      x: 100,
      y: 100,
      isAccessible: false,
    },
  });

  const seatB = await prisma.seat.create({
    data: {
      venueId,
      section: 'Balcony',
      rowLabel: 'G',
      seatNumber: '2',
      x: 100,
      y: 300,
      isAccessible: true,
    },
  });

  publishedSlug1 = `tansen-in-blue-${runId}`;
  publishedSlug2 = `letters-from-calcutta-${runId}`;
  publishedSlug3 = `monsoon-tapes-${runId}`;
  draftSlug = `secret-draft-${runId}`;
  archivedSlug = `old-archived-${runId}`;

  const pub1 = await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: publishedSlug1,
      title: 'Tansen in Blue',
      category: `Classical-${runId}`,
      description: 'Midnight ragas with chamber brass.',
      status: 'PUBLISHED',
    },
  });

  const showOpen = await prisma.showtime.create({
    data: {
      eventId: pub1.id,
      startsAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });

  // Past showtime with ON_SALE status must ALSO be excluded from public APIs
  await prisma.showtime.create({
    data: {
      eventId: pub1.id,
      startsAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });

  // Closed future showtime must NOT appear in public showtimes
  await prisma.showtime.create({
    data: {
      eventId: pub1.id,
      startsAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
      holdDurationSeconds: 300,
      status: 'CLOSED',
    },
  });

  await prisma.showSeat.createMany({
    data: [
      {
        showtimeId: showOpen.id,
        seatId: seatA.id,
        priceMinor: 320000,
        currencyCode: 'INR',
        status: 'AVAILABLE',
      },
      {
        showtimeId: showOpen.id,
        seatId: seatB.id,
        priceMinor: 120000,
        currencyCode: 'INR',
        status: 'AVAILABLE',
      },
    ],
  });

  await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: publishedSlug2,
      title: 'Letters from Calcutta',
      category: `Classical-${runId}`,
      description: 'Contemporary string quartet.',
      status: 'PUBLISHED',
    },
  });

  const pub3 = await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: publishedSlug3,
      title: 'Monsoon Tapes',
      category: `Indie-${runId}`,
      description: 'Quadraphonic listening concert.',
      status: 'PUBLISHED',
    },
  });

  // Showtime with 0 seats instantiated yet
  await prisma.showtime.create({
    data: {
      eventId: pub3.id,
      startsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      holdDurationSeconds: 300,
      status: 'SCHEDULED',
    },
  });

  await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: draftSlug,
      title: 'Unreleased Draft Show',
      category: `Classical-${runId}`,
      description: 'Should remain hidden.',
      status: 'DRAFT',
    },
  });

  await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: archivedSlug,
      title: 'Archived Past Show',
      category: `Classical-${runId}`,
      description: 'Should remain hidden.',
      status: 'ARCHIVED',
    },
  });
});

afterAll(async () => {
  if (venueId) {
    await prisma.event.deleteMany({ where: { venueId } });
    await prisma.venue.deleteMany({ where: { id: venueId } });
  }
  if (organizerId) {
    await prisma.user.deleteMany({ where: { id: organizerId } });
  }
  await disconnectPrisma();
});

describe('Milestone 2C1 — Public Event Discovery & Detail API', () => {
  it('1, 2, 3, 13. returns only PUBLISHED events without Authorization header and hides DRAFT/ARCHIVED events', async () => {
    const res = await request(app).get(`/api/events?city=Mumbai-${runId}`);

    expect(res.status).toBe(200);
    const slugs = (res.body.events as Array<{ slug: string }>).map((e) => e.slug);
    expect(slugs).toContain(publishedSlug1);
    expect(slugs).toContain(publishedSlug2);
    expect(slugs).not.toContain(draftSlug);
    expect(slugs).not.toContain(archivedSlug);
  });

  it('4 & 13. GET /api/events/:slug returns published event details without auth and normalizes slug', async () => {
    const res = await request(app).get(`/api/events/${publishedSlug1.toUpperCase()}`);

    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({
      slug: publishedSlug1,
      title: 'Tansen in Blue',
      category: `Classical-${runId}`,
      description: 'Midnight ragas with chamber brass.',
    });
    expect(res.body.event.createdAt).toBeTypeOf('string');
  });

  it('5. returns 404 for unknown event slug', async () => {
    const res = await request(app).get(`/api/events/does-not-exist-${runId}`);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('EVENT_NOT_FOUND');
  });

  it('6. returns 404 for DRAFT and ARCHIVED event slugs', async () => {
    const draftRes = await request(app).get(`/api/events/${draftSlug}`);
    expect(draftRes.status).toBe(404);
    expect(draftRes.body.error).toBe('EVENT_NOT_FOUND');

    const archivedRes = await request(app).get(`/api/events/${archivedSlug}`);
    expect(archivedRes.status).toBe(404);
    expect(archivedRes.body.error).toBe('EVENT_NOT_FOUND');
  });

  it('7 & 12. returns safe venue details without organizerId, passwordHash, or layoutMetadata', async () => {
    const res = await request(app).get(`/api/events/${publishedSlug1}`);
    expect(res.status).toBe(200);

    const event = res.body.event;
    expect(event.organizerId).toBeUndefined();
    expect(event.organizer).toBeUndefined();
    expect(event.passwordHash).toBeUndefined();
    expect(event.refreshSessions).toBeUndefined();

    expect(event.venue).toEqual({
      id: venueId,
      name: `Royal Opera House ${runId}`,
      city: `Mumbai-${runId}`,
      address: 'Mama Parmanand Marg, Mumbai',
    });
    expect(event.venue.layoutMetadata).toBeUndefined();
    expect(event.venue.organizerId).toBeUndefined();
  });

  it('8. returns upcoming public showtimes with integer INR minor-unit prices and excludes past/CLOSED showtimes consistently', async () => {
    const detailRes = await request(app).get(`/api/events/${publishedSlug1}`);
    expect(detailRes.status).toBe(200);

    expect(detailRes.body.event.showtimes).toHaveLength(1);
    expect(detailRes.body.event.showtimes[0]).toMatchObject({
      status: 'ON_SALE',
      holdDurationSeconds: 300,
      minPriceMinor: 120000,
      maxPriceMinor: 320000,
      currencyCode: 'INR',
    });
    expect(Number.isInteger(detailRes.body.event.showtimes[0].minPriceMinor)).toBe(true);
    expect(Number.isInteger(detailRes.body.event.showtimes[0].maxPriceMinor)).toBe(true);

    // List endpoint must behave identically for the same event
    const listRes = await request(app).get(`/api/events?city=Mumbai-${runId}&limit=10`);
    expect(listRes.status).toBe(200);
    const listedPub1 = (listRes.body.events as Array<{ slug: string; showtimes: unknown[] }>).find(
      (e) => e.slug === publishedSlug1,
    );
    expect(listedPub1).toBeDefined();
    expect(listedPub1!.showtimes).toEqual(detailRes.body.event.showtimes);

    // Showtime with 0 seats returns null min/max prices and default INR currency
    const emptySeatRes = await request(app).get(`/api/events/${publishedSlug3}`);
    expect(emptySeatRes.status).toBe(200);
    expect(emptySeatRes.body.event.showtimes[0]).toMatchObject({
      status: 'SCHEDULED',
      minPriceMinor: null,
      maxPriceMinor: null,
      currencyCode: 'INR',
    });
  });

  it('9. supports deterministic pagination with partial final page and zero duplicates', async () => {
    const page1 = await request(app).get(`/api/events?city=Mumbai-${runId}&page=1&limit=2`);
    expect(page1.status).toBe(200);
    expect(page1.body.events).toHaveLength(2);
    expect(page1.body.pagination).toEqual({
      page: 1,
      limit: 2,
      total: 3,
      totalPages: 2,
    });

    const page2 = await request(app).get(`/api/events?city=Mumbai-${runId}&page=2&limit=2`);
    expect(page2.status).toBe(200);
    expect(page2.body.events).toHaveLength(1);
    expect(page2.body.pagination).toEqual({
      page: 2,
      limit: 2,
      total: 3,
      totalPages: 2,
    });

    const page1Slugs = (page1.body.events as Array<{ slug: string }>).map((e) => e.slug);
    const page2Slugs = (page2.body.events as Array<{ slug: string }>).map((e) => e.slug);
    const combined = new Set([...page1Slugs, ...page2Slugs]);
    expect(combined.size).toBe(3);
  });

  it('10. rejects invalid pagination parameters with 400', async () => {
    const zeroPage = await request(app).get('/api/events?page=0');
    expect(zeroPage.status).toBe(400);
    expect(zeroPage.body.error).toBe('VALIDATION_ERROR');

    const negativeLimit = await request(app).get('/api/events?limit=-5');
    expect(negativeLimit.status).toBe(400);

    const tooLargeLimit = await request(app).get('/api/events?limit=200');
    expect(tooLargeLimit.status).toBe(400);

    const nonNumericPage = await request(app).get('/api/events?page=abc');
    expect(nonNumericPage.status).toBe(400);
  });

  it('11. handles empty results cleanly with 200 and zero totals', async () => {
    const res = await request(app).get(`/api/events?city=NonExistentCity-${runId}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      events: [],
      pagination: {
        page: 1,
        limit: 12,
        total: 0,
        totalPages: 0,
      },
    });
  });

  it('14. supports case-insensitive q search across title, venue name, and city combined with filters & pagination', async () => {
    // Search by partial event title
    const byTitle = await request(app).get(`/api/events?city=Mumbai-${runId}&q=tansen`);
    expect(byTitle.status).toBe(200);
    expect(byTitle.body.events).toHaveLength(1);
    expect(byTitle.body.events[0].slug).toBe(publishedSlug1);

    // Search by venue name
    const byVenue = await request(app).get(`/api/events?q=${encodeURIComponent(`Opera House ${runId}`)}`);
    expect(byVenue.status).toBe(200);
    expect(byVenue.body.pagination.total).toBe(3);

    // Combined q + category + pagination across matching DB records
    const combined = await request(app).get(
      `/api/events?city=Mumbai-${runId}&category=Classical-${runId}&q=opera&page=1&limit=1`,
    );
    expect(combined.status).toBe(200);
    expect(combined.body.events).toHaveLength(1);
    expect(combined.body.pagination).toEqual({
      page: 1,
      limit: 1,
      total: 2,
      totalPages: 2,
    });

    // Empty search result
    const noMatch = await request(app).get(`/api/events?q=NoSuchMatch-${runId}`);
    expect(noMatch.status).toBe(200);
    expect(noMatch.body.events).toEqual([]);
    expect(noMatch.body.pagination.total).toBe(0);
  });
});
