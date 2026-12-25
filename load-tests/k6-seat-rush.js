import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

/**
 * Stagecraft M6.4B — k6 Seat-Rush Load Test
 *
 * Targets local/dev infrastructure ONLY. Never point at production.
 *
 * Required environment variables for the hold contention mix:
 *   BASE_URL    (default: http://127.0.0.1:4000)
 *   SHOWTIME_ID (optional UUID; enables GET /seats and POST /holds)
 *   SEAT_ID     (optional seat UUID; hot seat for contention testing)
 *   AUTH_TOKEN  (optional customer Bearer JWT for POST /holds)
 *
 * Traffic mix (when SHOWTIME_ID + SEAT_ID + AUTH_TOKEN are set):
 *   70% GET /api/events
 *   20% GET /api/shows/:showId/seats
 *   10% POST /api/shows/:showId/holds (hot seat contention)
 */

const BASE_URL = (__ENV.BASE_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');
const SHOWTIME_ID = __ENV.SHOWTIME_ID || '';
const SEAT_ID = __ENV.SEAT_ID || '';
const AUTH_TOKEN = __ENV.AUTH_TOKEN || '';

const eventsDuration = new Trend('endpoint_events_duration', true);
const seatsDuration = new Trend('endpoint_seats_duration', true);
const holdsDuration = new Trend('endpoint_holds_duration', true);

const holdCreatedCount = new Counter('hold_created_201');
const holdConflictCount = new Counter('hold_conflict_409');
const holdRateLimitedCount = new Counter('hold_rate_limited_429');
const serverErrorCount = new Counter('http_5xx_errors');
const unexpectedErrorRate = new Rate('unexpected_error_rate');

export const options = {
  stages: [
    { duration: '15s', target: 20 }, // Warm-up: 0 -> 20 VUs
    { duration: '45s', target: 50 }, // Sustained rush: 20 -> 50 VUs
    { duration: '15s', target: 50 }, // Peak seat contention
    { duration: '15s', target: 0 },  // Cool-down
  ],
  thresholds: {
    endpoint_events_duration: ['p(50)<150', 'p(95)<300', 'p(99)<600'],
    endpoint_seats_duration: ['p(50)<150', 'p(95)<300', 'p(99)<600'],
    endpoint_holds_duration: ['p(50)<400', 'p(95)<800', 'p(99)<1200'],
    unexpected_error_rate: ['rate<0.01'],
    http_5xx_errors: ['count==0'],
  },
};

function recordServerErrors(res) {
  if (res.status >= 500) {
    serverErrorCount.add(1);
    unexpectedErrorRate.add(1);
    return true;
  }
  return false;
}

export default function () {
  const roll = Math.random();
  const canRunShows = SHOWTIME_ID.length > 0;
  const canRunHolds = canRunShows && SEAT_ID.length > 0 && AUTH_TOKEN.length > 0;

  if (canRunHolds && roll >= 0.9) {
    const idemKey = `k6-${__VU}-${__ITER}-${Date.now()}`;
    const res = http.post(
      `${BASE_URL}/api/shows/${encodeURIComponent(SHOWTIME_ID)}/holds`,
      JSON.stringify({ seatIds: [SEAT_ID] }),
      {
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${AUTH_TOKEN}`,
          'Idempotency-Key': idemKey,
        },
        tags: { endpoint: 'holds' },
      },
    );

    holdsDuration.add(res.timings.duration);

    if (res.status === 201) {
      holdCreatedCount.add(1);
      unexpectedErrorRate.add(0);
    } else if (res.status === 409) {
      // Expected seat contention conflict (not a system failure).
      holdConflictCount.add(1);
      unexpectedErrorRate.add(0);
    } else if (res.status === 429) {
      // Expected rate-limit response under single-IP load (not a 5xx failure).
      holdRateLimitedCount.add(1);
      unexpectedErrorRate.add(0);
    } else if (!recordServerErrors(res)) {
      unexpectedErrorRate.add(1);
    }

    check(res, {
      'holds returned expected status (201/409/429)': (r) =>
        r.status === 201 || r.status === 409 || r.status === 429,
    });
  } else if (canRunShows && roll >= 0.7) {
    const res = http.get(
      `${BASE_URL}/api/shows/${encodeURIComponent(SHOWTIME_ID)}/seats`,
      { tags: { endpoint: 'seats' } },
    );

    seatsDuration.add(res.timings.duration);

    if (!recordServerErrors(res)) {
      unexpectedErrorRate.add(res.status === 200 ? 0 : 1);
    }

    check(res, {
      'seats returned 200': (r) => r.status === 200,
    });
  } else {
    const res = http.get(`${BASE_URL}/api/events`, {
      tags: { endpoint: 'events' },
    });

    eventsDuration.add(res.timings.duration);

    if (!recordServerErrors(res)) {
      unexpectedErrorRate.add(res.status === 200 ? 0 : 1);
    }

    check(res, {
      'events returned 200': (r) => r.status === 200,
    });
  }

  sleep(0.2);
}
