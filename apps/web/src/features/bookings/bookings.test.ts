import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, resetApiAuthState, setAccessToken } from '../../lib/api';
import { formatINR } from '../../lib/format';
import type { CustomerBookingListItemDto } from '../../types/bookings';
import { DEFAULT_BOOKINGS_PAGE_SIZE, fetchMyBookingsApi } from './bookingsApi';
import {
  canGoToNextPage,
  canGoToPreviousPage,
  createBookingsListRequestTracker,
  formatSeatCountLabel,
  getBookingActionMeta,
  isPendingHoldActive,
} from './bookingsUtils';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeBookingItem(
  overrides: Partial<CustomerBookingListItemDto> = {},
): CustomerBookingListItemDto {
  return {
    id: 'booking-123',
    status: 'CONFIRMED',
    totalMinor: 250000,
    currencyCode: 'INR',
    expiresAt: null,
    confirmedAt: '2026-12-25T12:00:00.000Z',
    createdAt: '2026-12-25T11:55:00.000Z',
    itemCount: 2,
    event: {
      slug: 'chamber-jazz-night',
      title: 'Chamber Jazz Night',
      venueName: 'Stagecraft Hall',
      venueCity: 'Bengaluru',
    },
    showtime: {
      id: 'show-1',
      startsAt: '2026-12-30T14:00:00.000Z',
    },
    ...overrides,
  };
}

describe('M5 Step 5A — My Bookings', () => {
  beforeEach(() => {
    resetApiAuthState();
    setAccessToken('customer-jwt');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetApiAuthState();
  });

  it('calls GET /api/bookings/me with default page=1 and limit=12 and attaches Authorization', async () => {
    const sampleBooking = makeBookingItem();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({
        bookings: [sampleBooking],
        pagination: { page: 1, limit: 12, total: 1, totalPages: 1 },
      }),
    );

    const res = await fetchMyBookingsApi();
    expect(DEFAULT_BOOKINGS_PAGE_SIZE).toBe(12);
    expect(res.bookings).toHaveLength(1);
    expect(res.bookings[0].event.title).toBe('Chamber Jazz Night');
    expect(formatINR(res.bookings[0].totalMinor)).toBe('₹2,500');

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/bookings/me?page=1&limit=12');
    expect(init?.method).toBe('GET');
    expect((init?.headers as Headers).get('Authorization')).toBe('Bearer customer-jwt');
  });

  it('forwards custom pagination parameters and AbortSignal', async () => {
    const controller = new AbortController();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({
        bookings: [],
        pagination: { page: 3, limit: 6, total: 0, totalPages: 0 },
      }),
    );

    const res = await fetchMyBookingsApi({ page: 3, limit: 6, signal: controller.signal });
    expect(res.pagination).toEqual({ page: 3, limit: 6, total: 0, totalPages: 0 });

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/bookings/me?page=3&limit=6');
    expect(init?.signal).toBe(controller.signal);
  });

  it('propagates typed ApiClientError when the bookings list endpoint fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(
        { error: 'INTERNAL_ERROR', message: 'Database temporarily unavailable.' },
        500,
      ),
    );

    await expect(fetchMyBookingsApi({ page: 1, limit: 12 })).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'Database temporarily unavailable.',
    } satisfies Partial<ApiClientError>);
  });

  it('distinguishes confirmed ticket navigation and terminal booking actions', () => {
    const confirmed = getBookingActionMeta(makeBookingItem({ status: 'CONFIRMED' }));
    expect(confirmed.statusLabel).toBe('Confirmed');
    expect(confirmed.primaryLabel).toBe('View Ticket');
    expect(confirmed.primaryTo).toBe('/bookings/booking-123');
    expect(confirmed.secondaryLabel).toBeNull();
    expect(confirmed.note).toBeNull();

    const expired = getBookingActionMeta(
      makeBookingItem({ status: 'EXPIRED', confirmedAt: null }),
    );
    expect(expired.statusLabel).toBe('Expired');
    expect(expired.primaryLabel).toBe('View Details');
    expect(expired.primaryTo).toBe('/bookings/booking-123');

    const cancelled = getBookingActionMeta(
      makeBookingItem({ status: 'CANCELLED', confirmedAt: null }),
    );
    expect(cancelled.statusLabel).toBe('Cancelled');
    expect(cancelled.primaryLabel).toBe('View Details');
    expect(cancelled.primaryTo).toBe('/bookings/booking-123');
  });

  it('shows Continue Checkout only for valid future PENDING_HOLD bookings', () => {
    const nowMs = Date.parse('2026-12-25T15:00:00.000Z');

    const activeBooking = makeBookingItem({
      status: 'PENDING_HOLD',
      confirmedAt: null,
      expiresAt: '2026-12-25T15:04:00.000Z',
    });
    expect(isPendingHoldActive(activeBooking, nowMs)).toBe(true);

    const activeMeta = getBookingActionMeta(activeBooking, nowMs);
    expect(activeMeta.statusLabel).toBe('Pending Hold');
    expect(activeMeta.primaryLabel).toBe('Continue Checkout');
    expect(activeMeta.primaryTo).toBe('/bookings/booking-123/checkout');
    expect(activeMeta.secondaryLabel).toBe('View Details');
    expect(activeMeta.secondaryTo).toBe('/bookings/booking-123');
    expect(activeMeta.isHoldElapsed).toBe(false);

    const exactExpiry = makeBookingItem({
      status: 'PENDING_HOLD',
      confirmedAt: null,
      expiresAt: '2026-12-25T15:00:00.000Z',
    });
    const pastExpiry = makeBookingItem({
      status: 'PENDING_HOLD',
      confirmedAt: null,
      expiresAt: '2026-12-25T14:59:59.000Z',
    });
    const nullExpiry = makeBookingItem({
      status: 'PENDING_HOLD',
      confirmedAt: null,
      expiresAt: null,
    });
    const invalidExpiry = makeBookingItem({
      status: 'PENDING_HOLD',
      confirmedAt: null,
      expiresAt: 'not-a-date',
    });

    for (const booking of [exactExpiry, pastExpiry, nullExpiry, invalidExpiry]) {
      expect(isPendingHoldActive(booking, nowMs)).toBe(false);
      const meta = getBookingActionMeta(booking, nowMs);
      expect(meta.statusLabel).toBe('Pending Hold');
      expect(meta.primaryLabel).toBe('View Details');
      expect(meta.primaryTo).toBe('/bookings/booking-123');
      expect(meta.secondaryLabel).toBeNull();
      expect(meta.isHoldElapsed).toBe(true);
      expect(meta.note).toContain('Hold time has elapsed');
      expect(meta.note?.toUpperCase()).not.toContain('EXPIRED');
    }
  });

  it('formats singular and plural seat counts', () => {
    expect(formatSeatCountLabel(1)).toBe('1 seat');
    expect(formatSeatCountLabel(4)).toBe('4 seats');
  });

  it('handles pagination bounds including zero bookings and zero total pages', () => {
    expect(
      canGoToPreviousPage({ page: 1, limit: 12, total: 0, totalPages: 0 }),
    ).toBe(false);
    expect(canGoToNextPage({ page: 1, limit: 12, total: 0, totalPages: 0 })).toBe(false);

    expect(
      canGoToPreviousPage({ page: 1, limit: 12, total: 5, totalPages: 1 }),
    ).toBe(false);
    expect(canGoToNextPage({ page: 1, limit: 12, total: 5, totalPages: 1 })).toBe(false);

    expect(
      canGoToPreviousPage({ page: 1, limit: 12, total: 25, totalPages: 3 }),
    ).toBe(false);
    expect(canGoToNextPage({ page: 1, limit: 12, total: 25, totalPages: 3 })).toBe(true);

    expect(
      canGoToPreviousPage({ page: 2, limit: 12, total: 25, totalPages: 3 }),
    ).toBe(true);
    expect(canGoToNextPage({ page: 2, limit: 12, total: 25, totalPages: 3 })).toBe(true);

    expect(
      canGoToPreviousPage({ page: 3, limit: 12, total: 25, totalPages: 3 }),
    ).toBe(true);
    expect(canGoToNextPage({ page: 3, limit: 12, total: 25, totalPages: 3 })).toBe(false);
  });

  it('invalidates stale page requests and in-flight requests on unmount', () => {
    const tracker = createBookingsListRequestTracker();

    const page1Request = tracker.beginRequest();
    expect(tracker.isCurrent(page1Request)).toBe(true);

    const page2Request = tracker.beginRequest();
    expect(tracker.isCurrent(page1Request)).toBe(false);
    expect(tracker.isCurrent(page2Request)).toBe(true);

    // Simulates effect cleanup on page change or unmount
    tracker.invalidate();
    expect(tracker.isCurrent(page2Request)).toBe(false);
  });
});
