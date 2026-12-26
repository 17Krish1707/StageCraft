import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, resetApiAuthState, setAccessToken } from '../../lib/api';
import {
  createEventShowtimeApi,
  createOrganizerEventApi,
  createOrganizerVenueApi,
  fetchEventShowtimesApi,
  fetchOrganizerAnalyticsApi,
  fetchOrganizerEventsApi,
  fetchOrganizerVenueDetailApi,
  fetchOrganizerVenuesApi,
  fetchShowtimeMonitorApi,
  generateVenueSeatsApi,
  publishOrganizerEventApi,
} from './organizerApi';
import {
  buildVenueSeatPreview,
  computeRevenueAxisMax,
  createShowtimeMonitorRequestTracker,
  formatPercent,
  isOrganizerRole,
  MONITOR_FALLBACK_POLL_MS,
  parseAccessibleSeatRefs,
  parseRowLabels,
  shouldPollShowtimeMonitor,
  shouldSubscribeShowtimeMonitor,
  validateCreateEventForm,
  validateCreateShowtimeForm,
  validateCreateVenueForm,
  validateSeatSections,
} from './organizerUtils';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('M6.2 — Organizer Frontend', () => {
  beforeEach(() => {
    resetApiAuthState();
    setAccessToken('organizer-jwt');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetApiAuthState();
  });

  it('allows only ORGANIZER and ADMIN roles via isOrganizerRole()', () => {
    expect(isOrganizerRole('ORGANIZER')).toBe(true);
    expect(isOrganizerRole('ADMIN')).toBe(true);
    expect(isOrganizerRole('CUSTOMER')).toBe(false);
    expect(isOrganizerRole(null)).toBe(false);
    expect(isOrganizerRole(undefined)).toBe(false);
  });

  it('calls organizer venue read/write endpoints with expected URLs, methods, and auth', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ venues: [] }))
      .mockResolvedValueOnce(jsonResponse({ venue: { id: 'v-1', seats: [] } }))
      .mockResolvedValueOnce(jsonResponse({ venue: { id: 'v-1', name: 'Hall A' } }, 201))
      .mockResolvedValueOnce(jsonResponse({ venueId: 'v-1', createdCount: 4, sections: [] }, 201));

    await fetchOrganizerVenuesApi();
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/organizer/venues');
    expect(fetchSpy.mock.calls[0][1]?.method).toBe('GET');

    await fetchOrganizerVenueDetailApi('v-1');
    expect(fetchSpy.mock.calls[1][0]).toBe('/api/organizer/venues/v-1');

    await createOrganizerVenueApi({ name: 'Hall A', city: 'Bengaluru', address: '12 Main St' });
    expect(fetchSpy.mock.calls[2][0]).toBe('/api/organizer/venues');
    expect(fetchSpy.mock.calls[2][1]?.method).toBe('POST');

    await generateVenueSeatsApi('v-1', {
      sections: [{ name: 'Main', rows: ['A'], seatsPerRow: 4, accessibleSeats: [] }],
    });
    expect(fetchSpy.mock.calls[3][0]).toBe('/api/organizer/venues/v-1/seats');
    expect(fetchSpy.mock.calls[3][1]?.method).toBe('POST');
    expect((fetchSpy.mock.calls[3][1]?.headers as Headers).get('Authorization')).toBe(
      'Bearer organizer-jwt',
    );
  });

  it('calls organizer events, showtimes, publish, monitor, and analytics APIs with query params', async () => {
    const controller = new AbortController();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ events: [] }))
      .mockResolvedValueOnce(jsonResponse({ event: { id: 'e-1' } }, 201))
      .mockResolvedValueOnce(jsonResponse({ showtimes: [] }))
      .mockResolvedValueOnce(jsonResponse({ showtime: { id: 's-1', seatCount: 10 } }, 201))
      .mockResolvedValueOnce(jsonResponse({ event: { id: 'e-1', status: 'PUBLISHED' } }))
      .mockResolvedValueOnce(jsonResponse({ summary: { totalSeats: 10 }, seats: [], recentBookings: [] }))
      .mockResolvedValueOnce(jsonResponse({ scope: { eventId: 'e-1' } }));

    await fetchOrganizerEventsApi('DRAFT', controller.signal);
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/organizer/events?status=DRAFT');
    expect(fetchSpy.mock.calls[0][1]?.signal).toBe(controller.signal);

    await createOrganizerEventApi({
      venueId: 'v-1',
      title: 'Concert',
      category: 'Music',
      description: 'Live concert description text.',
    });
    expect(fetchSpy.mock.calls[1][0]).toBe('/api/organizer/events');
    expect(fetchSpy.mock.calls[1][1]?.method).toBe('POST');

    await fetchEventShowtimesApi('e-1');
    expect(fetchSpy.mock.calls[2][0]).toBe('/api/organizer/events/e-1/showtimes');

    await createEventShowtimeApi('e-1', {
      startsAt: '2027-01-01T14:00:00.000Z',
      status: 'ON_SALE',
      sectionPrices: [{ section: 'Orchestra', priceMinor: 150000 }],
    });
    expect(fetchSpy.mock.calls[3][0]).toBe('/api/organizer/events/e-1/showtimes');
    expect(fetchSpy.mock.calls[3][1]?.method).toBe('POST');

    await publishOrganizerEventApi('e-1');
    expect(fetchSpy.mock.calls[4][0]).toBe('/api/organizer/events/e-1/publish');
    expect(fetchSpy.mock.calls[4][1]?.method).toBe('PATCH');

    await fetchShowtimeMonitorApi('s-1');
    expect(fetchSpy.mock.calls[5][0]).toBe('/api/organizer/shows/s-1/monitor');

    await fetchOrganizerAnalyticsApi('e-1');
    expect(fetchSpy.mock.calls[6][0]).toBe('/api/organizer/analytics?eventId=e-1');
  });

  it('propagates typed ApiClientError on forbidden or validation failures', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ error: 'FORBIDDEN', message: 'You do not have permission to access this resource.' }, 403),
    );
    await expect(fetchShowtimeMonitorApi('s-other')).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 403,
      code: 'FORBIDDEN',
    } satisfies Partial<ApiClientError>);
  });

  it('validates venue, event, and showtime forms matching backend rules', () => {
    expect(validateCreateVenueForm({ name: 'A', city: 'BLR', address: '12345' })).not.toBeNull();
    expect(validateCreateVenueForm({ name: 'Hall', city: 'Bengaluru', address: '12 Residency Rd' })).toBeNull();

    expect(
      validateCreateEventForm({
        venueId: '',
        title: 'Show',
        slug: '',
        category: 'Music',
        description: 'Long enough description.',
      }),
    ).not.toBeNull();
    expect(
      validateCreateEventForm({
        venueId: 'v-1',
        title: 'Show',
        slug: 'BAD SLUG',
        category: 'Music',
        description: 'Long enough description.',
      }),
    ).not.toBeNull();
    expect(
      validateCreateEventForm({
        venueId: 'v-1',
        title: 'Night Jazz',
        slug: 'night-jazz',
        category: 'Jazz',
        description: 'Long enough description.',
      }),
    ).toBeNull();

    expect(
      validateCreateShowtimeForm({
        startsAtLocal: '2020-01-01T10:00',
        sectionPricesRupees: { Orchestra: '1500' },
        sections: ['Orchestra'],
      }),
    ).not.toBeNull();
    expect(
      validateCreateShowtimeForm({
        startsAtLocal: '2099-01-01T10:00',
        sectionPricesRupees: { Orchestra: '-5' },
        sections: ['Orchestra'],
      }),
    ).not.toBeNull();
    expect(
      validateCreateShowtimeForm({
        startsAtLocal: '2099-01-01T10:00',
        sectionPricesRupees: { Orchestra: '1500' },
        sections: ['Orchestra'],
      }),
    ).toBeNull();
  });

  it('parses row labels, accessible seat references, and builds seat layout preview coordinates', () => {
    expect(parseRowLabels(' A, B, , C ')).toEqual(['A', 'B', 'C']);

    expect(parseAccessibleSeatRefs('')).toEqual({ ok: true, refs: [] });
    expect(parseAccessibleSeatRefs('A-1, B-4')).toEqual({
      ok: true,
      refs: [
        { rowLabel: 'A', seatNumber: 1 },
        { rowLabel: 'B', seatNumber: 4 },
      ],
    });
    expect(parseAccessibleSeatRefs('A1').ok).toBe(false);
    expect(parseAccessibleSeatRefs('A-1, a-1').ok).toBe(false);

    const preview = buildVenueSeatPreview([
      {
        name: 'Orchestra',
        rows: ['A'],
        seatsPerRow: 4,
        aisleAfterSeat: 2,
        accessibleSeats: [{ rowLabel: 'A', seatNumber: 1 }],
      },
    ]);
    expect(preview).toHaveLength(4);
    expect(preview[0].isAccessible).toBe(true);
    expect(preview[1].isAccessible).toBe(false);
    // Aisle gap widens spacing between seat 2 and seat 3
    expect(preview[2].x - preview[1].x).toBeGreaterThan(preview[1].x - preview[0].x);
    expect(formatPercent(40)).toBe('40%');
    expect(formatPercent(33.33)).toBe('33.3%');
  });

  it('rejects duplicate sections, duplicate rows, and out-of-range accessible seat refs', () => {
    expect(
      validateSeatSections([
        { name: 'Orchestra', rows: ['A'], seatsPerRow: 4, accessibleSeats: [] },
        { name: 'orchestra', rows: ['B'], seatsPerRow: 4, accessibleSeats: [] },
      ]),
    ).toContain('Duplicate section');

    expect(
      validateSeatSections([
        { name: 'Orchestra', rows: ['A', 'a'], seatsPerRow: 4, accessibleSeats: [] },
      ]),
    ).toContain('Duplicate row');

    expect(
      validateSeatSections([
        { name: 'Orchestra', rows: ['A'], seatsPerRow: 4, accessibleSeats: [{ rowLabel: 'Z', seatNumber: 1 }] },
      ]),
    ).toContain('unknown row');

    expect(
      validateSeatSections([
        { name: 'Orchestra', rows: ['A'], seatsPerRow: 4, accessibleSeats: [{ rowLabel: 'A', seatNumber: 5 }] },
      ]),
    ).toContain('exceeds seatsPerRow');

    expect(
      validateSeatSections([
        { name: 'Orchestra', rows: ['A', 'B'], seatsPerRow: 4, aisleAfterSeat: 2, accessibleSeats: [{ rowLabel: 'A', seatNumber: 1 }] },
      ]),
    ).toBeNull();
  });

  it('M6.3: checks realtime subscription eligibility strictly matching backend rules', () => {
    const nowMs = Date.parse('2026-12-25T12:00:00.000Z');
    const makeMonitor = (overrides: {
      eventStatus?: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
      showStatus?: 'SCHEDULED' | 'ON_SALE' | 'CLOSED' | string;
      startsAt?: string;
    }) => ({
      showtime: {
        id: 'show-1',
        startsAt: overrides.startsAt ?? '2026-12-26T12:00:00.000Z',
        holdDurationSeconds: 300,
        status: (overrides.showStatus ?? 'ON_SALE') as 'SCHEDULED' | 'ON_SALE' | 'CLOSED',
        event: {
          id: 'evt-1',
          slug: 'symphony',
          title: 'Symphony',
          category: 'Classical',
          status: overrides.eventStatus ?? 'PUBLISHED',
          venueName: 'Hall',
          venueCity: 'Bengaluru',
        },
      },
    });

    expect(shouldSubscribeShowtimeMonitor(makeMonitor({ showStatus: 'SCHEDULED' }), nowMs)).toBe(true);
    expect(shouldSubscribeShowtimeMonitor(makeMonitor({ showStatus: 'ON_SALE' }), nowMs)).toBe(true);
    expect(shouldSubscribeShowtimeMonitor(makeMonitor({ eventStatus: 'DRAFT' }), nowMs)).toBe(false);
    expect(shouldSubscribeShowtimeMonitor(makeMonitor({ eventStatus: 'ARCHIVED' }), nowMs)).toBe(false);
    expect(shouldSubscribeShowtimeMonitor(makeMonitor({ showStatus: 'CLOSED' }), nowMs)).toBe(false);
    expect(shouldSubscribeShowtimeMonitor(makeMonitor({ showStatus: 'UNKNOWN' }), nowMs)).toBe(false);
    expect(
      shouldSubscribeShowtimeMonitor(makeMonitor({ startsAt: '2026-12-25T12:00:00.000Z' }), nowMs),
    ).toBe(false);
    expect(
      shouldSubscribeShowtimeMonitor(makeMonitor({ startsAt: '2026-12-24T12:00:00.000Z' }), nowMs),
    ).toBe(false);
    expect(shouldSubscribeShowtimeMonitor(makeMonitor({ startsAt: 'not-a-date' }), nowMs)).toBe(false);
    expect(shouldSubscribeShowtimeMonitor(null, nowMs)).toBe(false);
  });

  it('M6.3: discards stale monitor requests, route switches, and unmount completions', () => {
    const tracker = createShowtimeMonitorRequestTracker();
    tracker.enterShowtime('show-A');

    const req1 = tracker.beginRequest();
    expect(tracker.isCurrent(req1)).toBe(true);

    const req2 = tracker.beginRequest();
    expect(tracker.isCurrent(req1)).toBe(false);
    expect(tracker.isCurrent(req2)).toBe(true);

    // Navigating to show-B invalidates show-A's latest request
    tracker.enterShowtime('show-B');
    expect(tracker.isCurrent(req2)).toBe(false);

    const reqB = tracker.beginRequest();
    expect(tracker.isCurrent(reqB)).toBe(true);

    // Unmount invalidates active request
    tracker.enterShowtime(undefined);
    expect(tracker.isCurrent(reqB)).toBe(false);
  });

  it('M6.3: enables 30-second fallback polling only when eligible and reconnecting', () => {
    expect(MONITOR_FALLBACK_POLL_MS).toBe(30_000);
    expect(shouldPollShowtimeMonitor(true, 'reconnecting')).toBe(true);
    expect(shouldPollShowtimeMonitor(true, 'connected')).toBe(false);
    expect(shouldPollShowtimeMonitor(true, 'connecting')).toBe(false);
    expect(shouldPollShowtimeMonitor(false, 'reconnecting')).toBe(false);
    expect(shouldPollShowtimeMonitor(false, 'connected')).toBe(false);
  });

  it('computes clean INR axis ceilings for single-day and multi-day revenue charts', () => {
    // Zero revenue returns sensible ₹1,000 scale
    expect(computeRevenueAxisMax(0, false)).toBe(100_000);
    // Single-day ₹3,600 gets generous headroom (next clean bracket above ₹5,400 -> ₹10,000)
    expect(computeRevenueAxisMax(360_000, true)).toBe(1_000_000);
    // Multi-day ₹3,600 gets tighter headroom (next clean bracket above ₹4,140 -> ₹5,000)
    expect(computeRevenueAxisMax(360_000, false)).toBe(500_000);
    // Multi-day ₹1,800 -> ₹2,500
    expect(computeRevenueAxisMax(180_000, false)).toBe(250_000);
  });
});
