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
  formatPercent,
  isOrganizerRole,
  parseAccessibleSeatRefs,
  parseRowLabels,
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
});
