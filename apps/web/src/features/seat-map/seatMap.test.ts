import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, resetApiAuthState, setAccessToken } from '../../lib/api';
import { createSeatHoldApi, fetchShowSeatsApi } from '../../lib/showsApi';
import type { PublicShowSeatsResponse } from '../../types/shows';
import {
  buildHoldSignature,
  computeRemainingMs,
  createShowtimeRequestTracker,
  formatCountdown,
  isDefinitiveHoldRejection,
  mapShowSeatsToMapData,
  MAX_SEATS_PER_HOLD,
  resolvePendingHoldAttempt,
  toggleSeatSelection,
} from './seatMapUtils';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Live seat availability, selection & holds', () => {
  beforeEach(() => {
    resetApiAuthState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetApiAuthState();
  });

  it('loads live seat availability from GET /api/shows/:showId/seats and maps sections dynamically', async () => {
    const mockResponse: PublicShowSeatsResponse = {
      showtimeId: 'show-123',
      seats: [
        {
          showSeatId: 'ss-1',
          seatId: 's-1',
          section: 'Balcony',
          rowLabel: 'B',
          seatNumber: '1',
          x: 120,
          y: 260,
          isAccessible: false,
          priceMinor: 120000,
          currencyCode: 'INR',
          status: 'AVAILABLE',
        },
        {
          showSeatId: 'ss-2',
          seatId: 's-2',
          section: 'Orchestra',
          rowLabel: 'A',
          seatNumber: '1',
          x: 100,
          y: 120,
          isAccessible: true,
          priceMinor: 250000,
          currencyCode: 'INR',
          status: 'HELD',
        },
      ],
    };

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse(mockResponse));

    const res = await fetchShowSeatsApi('show-123');
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/shows/show-123/seats');

    const mapData = mapShowSeatsToMapData(res);
    expect(mapData.seats).toHaveLength(2);
    // Sections sorted top-to-bottom by minY
    expect(mapData.sections.map((s) => s.name)).toEqual(['Orchestra', 'Balcony']);
    expect(mapData.sections[0].minPriceMinor).toBe(250000);
    expect(mapData.seats[1].isAccessible).toBe(true);
    expect(mapData.seats[1].status).toBe('HELD');
  });

  it('handles empty seat inventory cleanly without fabricating seats', () => {
    const mapData = mapShowSeatsToMapData({ showtimeId: 'empty-show', seats: [] });
    expect(mapData.seats).toEqual([]);
    expect(mapData.sections).toEqual([]);
  });

  it('allows selecting AVAILABLE seats up to 6 and blocks HELD/BOOKED seats', () => {
    let selected: string[] = [];

    // HELD and BOOKED cannot be selected
    expect(
      toggleSeatSelection(selected, { id: 'held-1', status: 'HELD' }),
    ).toEqual({ nextSelectedIds: [], limitReached: false });
    expect(
      toggleSeatSelection(selected, { id: 'booked-1', status: 'BOOKED' }),
    ).toEqual({ nextSelectedIds: [], limitReached: false });

    // Select 6 AVAILABLE seats
    for (let i = 1; i <= MAX_SEATS_PER_HOLD; i += 1) {
      const res = toggleSeatSelection(selected, { id: `seat-${i}`, status: 'AVAILABLE' });
      expect(res.limitReached).toBe(false);
      selected = res.nextSelectedIds;
    }
    expect(selected).toHaveLength(6);

    // 7th seat triggers limitReached
    const overLimit = toggleSeatSelection(selected, { id: 'seat-7', status: 'AVAILABLE' });
    expect(overLimit.limitReached).toBe(true);
    expect(overLimit.nextSelectedIds).toHaveLength(6);

    // Deselecting works
    const deselected = toggleSeatSelection(selected, { id: 'seat-3', status: 'AVAILABLE' });
    expect(deselected.limitReached).toBe(false);
    expect(deselected.nextSelectedIds).toHaveLength(5);
  });

  it('sends POST /api/shows/:showId/holds with exact contract and Idempotency-Key header', async () => {
    setAccessToken('customer-jwt');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(
        {
          booking: {
            id: 'booking-1',
            showtimeId: 'show-123',
            status: 'PENDING_HOLD',
            totalMinor: 250000,
            currencyCode: 'INR',
            expiresAt: '2026-12-24T15:00:00.000Z',
            createdAt: '2026-12-24T14:55:00.000Z',
            items: [{ showSeatId: 'ss-1', seatId: 's-1', priceMinor: 250000, currencyCode: 'INR' }],
          },
        },
        201,
      ),
    );

    const res = await createSeatHoldApi({
      showId: 'show-123',
      seatIds: ['s-1'],
      idempotencyKey: 'idem-uuid-123',
    });

    expect(res.booking.id).toBe('booking-1');
    expect(res.booking.totalMinor).toBe(250000);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/shows/show-123/holds');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Headers).get('Idempotency-Key')).toBe('idem-uuid-123');
    expect((init?.headers as Headers).get('Authorization')).toBe('Bearer customer-jwt');
    expect(JSON.parse(init?.body as string)).toEqual({ seatIds: ['s-1'] });
  });

  it('surfaces 409 SEATS_UNAVAILABLE conflict as ApiClientError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(
        { error: 'SEATS_UNAVAILABLE', message: 'One or more requested seats are no longer available.' },
        409,
      ),
    );

    try {
      await createSeatHoldApi({
        showId: 'show-123',
        seatIds: ['s-1'],
        idempotencyKey: 'idem-conflict',
      });
      expect.fail('Expected ApiClientError');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiClientError);
      expect((error as ApiClientError).status).toBe(409);
      expect((error as ApiClientError).code).toBe('SEATS_UNAVAILABLE');
    }
  });

  it('derives hold countdown from absolute expiresAt timestamp (handles background tab jump)', () => {
    const start = Date.parse('2026-12-24T15:00:00.000Z');
    const expiresAt = '2026-12-24T15:05:00.000Z';

    expect(formatCountdown(computeRemainingMs(expiresAt, start))).toBe('05:00');
    // Jump ahead 3m15s (simulating throttled background tab)
    expect(formatCountdown(computeRemainingMs(expiresAt, start + 195_000))).toBe('01:45');
    // Clamps cleanly at 00:00 after expiry
    expect(computeRemainingMs(expiresAt, start + 400_000)).toBe(0);
    expect(formatCountdown(computeRemainingMs(expiresAt, start + 400_000))).toBe('00:00');
  });

  it('distinguishes definitive business rejections from ambiguous 409/5xx/network/abort errors', () => {
    // Definitive rejections clear pending key
    expect(isDefinitiveHoldRejection(new ApiClientError(409, 'SEATS_UNAVAILABLE', 'taken'))).toBe(true);
    expect(isDefinitiveHoldRejection(new ApiClientError(400, 'SEATS_NOT_IN_SHOWTIME', 'missing'))).toBe(true);
    expect(isDefinitiveHoldRejection(new ApiClientError(404, 'SHOWTIME_NOT_FOUND', 'gone'))).toBe(true);
    expect(isDefinitiveHoldRejection(new ApiClientError(400, 'VALIDATION_ERROR', 'invalid'))).toBe(true);

    // Ambiguous errors MUST preserve pending key (including 409 IDEMPOTENCY_KEY_IN_PROGRESS!)
    expect(
      isDefinitiveHoldRejection(new ApiClientError(409, 'IDEMPOTENCY_KEY_IN_PROGRESS', 'running')),
    ).toBe(false);
    expect(isDefinitiveHoldRejection(new ApiClientError(409, 'UNKNOWN_CONFLICT', 'unknown'))).toBe(false);
    expect(isDefinitiveHoldRejection(new ApiClientError(500, 'INTERNAL_SERVER_ERROR', 'err'))).toBe(false);
    expect(isDefinitiveHoldRejection(new ApiClientError(503, 'SERVICE_UNAVAILABLE', 'down'))).toBe(false);
    expect(isDefinitiveHoldRejection(new TypeError('Failed to fetch'))).toBe(false);
    expect(isDefinitiveHoldRejection(new DOMException('Aborted', 'AbortError'))).toBe(false);
  });

  it('reuses identical key and sorted seatIds across ambiguous retries, and generates a new key for a new selection', async () => {
    let keyCounter = 0;
    const genKey = () => `idem-key-${++keyCounter}`;

    // Canonical signature ignores input order
    expect(buildHoldSignature('show-1', ['s-2', 's-1'])).toBe(
      buildHoldSignature('show-1', ['s-1', 's-2']),
    );

    const attempt1 = resolvePendingHoldAttempt(null, 'show-1', ['s-2', 's-1'], genKey);
    expect(attempt1).toEqual({
      showId: 'show-1',
      sortedSeatIds: ['s-1', 's-2'],
      signature: 'show-1:s-1,s-2',
      idempotencyKey: 'idem-key-1',
    });

    // Retry with same seats (even in different order) reuses exact same attempt & key
    const retry = resolvePendingHoldAttempt(attempt1, 'show-1', ['s-1', 's-2'], genKey);
    expect(retry).toBe(attempt1);
    expect(retry.idempotencyKey).toBe('idem-key-1');
    expect(keyCounter).toBe(1);

    // Lost response -> retry with same key and identical seatIds -> succeeds cleanly
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('Network response lost'))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            booking: {
              id: 'booking-replayed',
              showtimeId: 'show-1',
              status: 'PENDING_HOLD',
              totalMinor: 400000,
              currencyCode: 'INR',
              expiresAt: '2026-12-24T15:05:00.000Z',
              createdAt: '2026-12-24T15:00:00.000Z',
              items: [],
            },
          },
          201,
        ),
      );

    await expect(
      createSeatHoldApi({
        showId: attempt1.showId,
        seatIds: attempt1.sortedSeatIds,
        idempotencyKey: attempt1.idempotencyKey,
      }),
    ).rejects.toThrow(TypeError);

    const replayed = await createSeatHoldApi({
      showId: retry.showId,
      seatIds: retry.sortedSeatIds,
      idempotencyKey: retry.idempotencyKey,
    });
    expect(replayed.booking.id).toBe('booking-replayed');
    expect((fetchSpy.mock.calls[0][1]?.headers as Headers).get('Idempotency-Key')).toBe('idem-key-1');
    expect((fetchSpy.mock.calls[1][1]?.headers as Headers).get('Idempotency-Key')).toBe('idem-key-1');
    expect(fetchSpy.mock.calls[0][1]?.body).toBe(fetchSpy.mock.calls[1][1]?.body);

    // Genuinely new seat selection generates a fresh key
    const attempt2 = resolvePendingHoldAttempt(null, 'show-1', ['s-3'], genKey);
    expect(attempt2.idempotencyKey).toBe('idem-key-2');
    expect(attempt2.signature).toBe('show-1:s-3');

    // Different showtime also generates a fresh key
    const attempt3 = resolvePendingHoldAttempt(attempt2, 'show-2', ['s-3'], genKey);
    expect(attempt3.idempotencyKey).toBe('idem-key-3');
  });

  it('ignores stale hold success from showtime A after navigating to showtime B', async () => {
    const tracker = createShowtimeRequestTracker();
    tracker.enterShowtime('show-A');

    let activeHold: string | null = null;
    let resolveA!: (value: string) => void;
    const holdAPromise = new Promise<string>((resolve) => {
      resolveA = resolve;
    });

    const tokenA = tracker.beginHoldRequest();
    const runA = holdAPromise.then((bookingId) => {
      if (!tracker.isActiveHoldRequest(tokenA)) return;
      activeHold = bookingId;
    });

    // Navigate to showtime B before A resolves
    tracker.enterShowtime('show-B');
    resolveA('booking-from-A');
    await runA;

    expect(activeHold).toBeNull();
    expect(tracker.finishHoldRequest(tokenA)).toBe(false);
  });

  it('ignores stale hold error and ambiguous state from showtime A after navigating to showtime B', async () => {
    const tracker = createShowtimeRequestTracker();
    tracker.enterShowtime('show-A');

    let holdError: string | null = null;
    let isHoldAmbiguous = false;
    let rejectA!: (reason: unknown) => void;
    const holdAPromise = new Promise<never>((_resolve, reject) => {
      rejectA = reject;
    });

    const tokenA = tracker.beginHoldRequest();
    const runA = holdAPromise.catch((err: unknown) => {
      if (!tracker.isActiveHoldRequest(tokenA)) return;
      isHoldAmbiguous = !isDefinitiveHoldRejection(err);
      holdError = 'error-from-A';
    });

    tracker.enterShowtime('show-B');
    rejectA(new TypeError('network lost on A'));
    await runA;

    expect(holdError).toBeNull();
    expect(isHoldAmbiguous).toBe(false);
    expect(tracker.finishHoldRequest(tokenA)).toBe(false);
  });

  it('ignores stale availability refresh from showtime A after navigating to showtime B', async () => {
    const tracker = createShowtimeRequestTracker();
    tracker.enterShowtime('show-A');

    let currentShowSeats = 'none';
    let resolveRefreshA!: (seats: string) => void;
    const refreshAPromise = new Promise<string>((resolve) => {
      resolveRefreshA = resolve;
    });

    const tokenRefreshA = tracker.captureRefreshToken();
    const runRefreshA = refreshAPromise.then((seats) => {
      if (!tracker.isCurrentShowtime(tokenRefreshA)) return;
      currentShowSeats = seats;
    });

    tracker.enterShowtime('show-B');
    const tokenRefreshB = tracker.captureRefreshToken();
    if (tracker.isCurrentShowtime(tokenRefreshB)) {
      currentShowSeats = 'seats-B';
    }

    resolveRefreshA('seats-A');
    await runRefreshA;

    expect(currentShowSeats).toBe('seats-B');
  });

  it('prevents stale hold finally block from showtime A from unlocking showtime B submitting state', async () => {
    const tracker = createShowtimeRequestTracker();
    tracker.enterShowtime('show-A');

    let isSubmitting = false;
    let resolveA!: () => void;
    const holdAPromise = new Promise<void>((resolve) => {
      resolveA = resolve;
    });

    const tokenA = tracker.beginHoldRequest();
    isSubmitting = true;
    const runA = holdAPromise.finally(() => {
      if (tracker.finishHoldRequest(tokenA)) {
        isSubmitting = false;
      }
    });

    // Navigate to B and start a new hold on B
    tracker.enterShowtime('show-B');
    const tokenB = tracker.beginHoldRequest();
    isSubmitting = true;

    // Now A settles — its finally MUST NOT unlock B's submitting state!
    resolveA();
    await runA;

    expect(isSubmitting).toBe(true);
    expect(tracker.isActiveHoldRequest(tokenB)).toBe(true);

    // When B finishes, it cleanly unlocks its own submitting state.
    expect(tracker.finishHoldRequest(tokenB)).toBe(true);
    isSubmitting = false;
    expect(isSubmitting).toBe(false);
  });

  it('ignores older out-of-order refresh success for the same showtime', async () => {
    const tracker = createShowtimeRequestTracker();
    tracker.enterShowtime('show-A');

    let seatsData = 'none';
    let selectedSeats = ['s-1', 's-2'];
    let resolveA!: (val: { seats: string; available: string[] }) => void;
    let resolveB!: (val: { seats: string; available: string[] }) => void;

    const tokenA = tracker.captureRefreshToken();
    const runA = new Promise<{ seats: string; available: string[] }>((r) => {
      resolveA = r;
    }).then((res) => {
      if (!tracker.isLatestRefresh(tokenA)) return;
      seatsData = res.seats;
      selectedSeats = selectedSeats.filter((id) => res.available.includes(id));
    });

    const tokenB = tracker.captureRefreshToken();
    const runB = new Promise<{ seats: string; available: string[] }>((r) => {
      resolveB = r;
    }).then((res) => {
      if (!tracker.isLatestRefresh(tokenB)) return;
      seatsData = res.seats;
      selectedSeats = selectedSeats.filter((id) => res.available.includes(id));
    });

    // B finishes FIRST, A finishes LAST -> A must NOT overwrite B!
    resolveB({ seats: 'seats-from-B', available: ['s-1', 's-2'] });
    await runB;
    resolveA({ seats: 'stale-seats-from-A', available: [] });
    await runA;

    expect(seatsData).toBe('seats-from-B');
    expect(selectedSeats).toEqual(['s-1', 's-2']);
  });

  it('ignores older out-of-order refresh error for the same showtime', async () => {
    const tracker = createShowtimeRequestTracker();
    tracker.enterShowtime('show-A');

    let seatsData = 'none';
    let notFound = false;
    let rejectA!: (err: unknown) => void;
    let resolveB!: (val: string) => void;

    const tokenA = tracker.captureRefreshToken();
    const runA = new Promise<string>((_r, rej) => {
      rejectA = rej;
    }).catch(() => {
      if (!tracker.isLatestRefresh(tokenA)) return;
      notFound = true;
    });

    const tokenB = tracker.captureRefreshToken();
    const runB = new Promise<string>((r) => {
      resolveB = r;
    }).then((val) => {
      if (!tracker.isLatestRefresh(tokenB)) return;
      seatsData = val;
    });

    resolveB('seats-from-B');
    await runB;
    rejectA(new ApiClientError(404, 'SHOWTIME_NOT_FOUND', 'stale 404'));
    await runA;

    expect(seatsData).toBe('seats-from-B');
    expect(notFound).toBe(false);
  });

  it('keeps initial event details when a later seat refresh supersedes initial seat data', async () => {
    const tracker = createShowtimeRequestTracker();
    tracker.enterShowtime('show-A');

    let eventTitle: string | null = null;
    let seatsData: string | null = null;
    let loading = true;

    const loadToken = tracker.captureShowtimeToken();
    const initialSeatsToken = tracker.captureRefreshToken();

    let resolveInitial!: (val: { event: string; seats: string }) => void;
    const initialPromise = new Promise<{ event: string; seats: string }>((r) => {
      resolveInitial = r;
    }).then((res) => {
      if (!tracker.isCurrentShowtime(loadToken)) return;
      eventTitle = res.event;
      if (tracker.isLatestRefresh(initialSeatsToken)) {
        seatsData = res.seats;
      }
      loading = false;
    });

    // A later refresh starts and completes before initialPromise settles.
    const laterRefreshToken = tracker.captureRefreshToken();
    if (tracker.isLatestRefresh(laterRefreshToken)) {
      seatsData = 'fresh-refresh-seats';
    }

    resolveInitial({ event: 'Real Event Title', seats: 'stale-initial-seats' });
    await initialPromise;

    expect(eventTitle).toBe('Real Event Title');
    expect(seatsData).toBe('fresh-refresh-seats');
    expect(loading).toBe(false);
  });
});
