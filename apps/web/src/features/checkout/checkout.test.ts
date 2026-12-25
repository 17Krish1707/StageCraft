import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, resetApiAuthState, setAccessToken } from '../../lib/api';
import type { CustomerBookingDetailDto } from '../../types/payments';
import {
  canProceedToPayment,
  canReleaseHold,
  closeOwnedRazorpayInstance,
  createBookingRequestTracker,
  deriveConfirmationViewState,
  doesBookingMatchRoute,
  extractVerifyPayload,
  isAmbiguousOrderError,
  isAmbiguousVerifyError,
  isManualReconciliationOrderError,
  isTicketPassView,
  resolveOrderIdempotencyKey,
  shouldResetOrderIdempotencyKey,
} from './checkoutUtils';
import {
  createPaymentOrderApi,
  fetchBookingDetailsApi,
  releaseBookingHoldApi,
  verifyCheckoutPaymentApi,
} from './paymentsApi';
import { buildRazorpayCheckoutOptions } from './razorpayCheckout';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeBaseBooking(
  overrides: Partial<CustomerBookingDetailDto> = {},
): CustomerBookingDetailDto {
  return {
    id: 'booking-1',
    status: 'PENDING_HOLD',
    totalMinor: 250000,
    currencyCode: 'INR',
    expiresAt: '2026-12-25T15:05:00.000Z',
    confirmedAt: null,
    createdAt: '2026-12-25T15:00:00.000Z',
    event: {
      id: 'evt-1',
      slug: 'chamber-jazz',
      title: 'Chamber Jazz Night',
      category: 'Classical & Jazz',
      venueName: 'Stagecraft Hall',
      venueCity: 'Bengaluru',
    },
    showtime: {
      id: 'show-1',
      startsAt: '2026-12-30T14:00:00.000Z',
      status: 'ON_SALE',
    },
    items: [
      {
        showSeatId: 'ss-1',
        seatId: 's-1',
        section: 'Orchestra',
        rowLabel: 'A',
        seatNumber: '1',
        priceMinor: 250000,
        currencyCode: 'INR',
      },
    ],
    paymentAttempts: [],
    ...overrides,
  };
}

describe('M3 Step 3A3 — Frontend Razorpay Checkout & Booking Confirmation', () => {
  beforeEach(() => {
    resetApiAuthState();
    setAccessToken('customer-jwt');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetApiAuthState();
  });

  it('calls POST /api/bookings/:bookingId/payments/order with Idempotency-Key header and empty JSON body', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(
        {
          paymentAttempt: {
            id: 'att-1',
            bookingId: 'booking-1',
            provider: 'RAZORPAY',
            providerOrderId: 'order_test_1',
            amountMinor: 250000,
            currencyCode: 'INR',
            status: 'ORDER_CREATED',
          },
          checkout: {
            keyId: 'rzp_test_public',
            orderId: 'order_test_1',
            amountMinor: 250000,
            currencyCode: 'INR',
          },
        },
        201,
      ),
    );

    const res = await createPaymentOrderApi('booking-1', 'order-idem-1');
    expect(res.checkout.orderId).toBe('order_test_1');

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/bookings/booking-1/payments/order');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Headers).get('Idempotency-Key')).toBe('order-idem-1');
    expect((init?.headers as Headers).get('Authorization')).toBe('Bearer customer-jwt');
    expect(init?.body).toBe('{}');
  });

  it('calls POST /api/bookings/:bookingId/payments/verify with exact 3 Razorpay callback fields', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({
        outcome: 'CONFIRMED',
        booking: {
          id: 'booking-1',
          status: 'CONFIRMED',
          totalMinor: 250000,
          currencyCode: 'INR',
          confirmedAt: '2026-12-25T15:02:00.000Z',
        },
        paymentTransaction: {
          id: 'tx-1',
          providerPaymentId: 'pay_test_1',
          amountMinor: 250000,
          currencyCode: 'INR',
          status: 'CAPTURED',
          capturedAt: '2026-12-25T15:02:00.000Z',
        },
      }),
    );

    const rawCallback = extractVerifyPayload({
      razorpay_order_id: 'order_test_1',
      razorpay_payment_id: 'pay_test_1',
      razorpay_signature: 'sig_hex_1',
    });
    const res = await verifyCheckoutPaymentApi('booking-1', rawCallback);

    expect(res.outcome).toBe('CONFIRMED');
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/bookings/booking-1/payments/verify');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({
      razorpay_order_id: 'order_test_1',
      razorpay_payment_id: 'pay_test_1',
      razorpay_signature: 'sig_hex_1',
    });
  });

  it('calls GET /api/bookings/:bookingId to load authoritative booking details', async () => {
    const mockBooking = makeBaseBooking({ status: 'CONFIRMED' });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse({ booking: mockBooking }));

    const res = await fetchBookingDetailsApi('booking-1');
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/bookings/booking-1');
    expect(res.booking.status).toBe('CONFIRMED');
  });

  it('reuses order idempotency key after ambiguous errors and resets on PAYMENT_ORDER_FAILED or IDEMPOTENCY_KEY_CONFLICT', () => {
    let counter = 0;
    const genKey = () => `order-key-${++counter}`;

    const key1 = resolveOrderIdempotencyKey(null, genKey);
    expect(key1).toBe('order-key-1');

    // Ambiguous errors MUST retain the same key
    expect(isAmbiguousOrderError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isAmbiguousOrderError(new DOMException('Aborted', 'AbortError'))).toBe(true);
    expect(isAmbiguousOrderError(new ApiClientError(503, 'PAYMENT_ORDER_UNCERTAIN', 'wait'))).toBe(true);
    expect(isAmbiguousOrderError(new ApiClientError(409, 'PAYMENT_ORDER_IN_PROGRESS', 'busy'))).toBe(true);
    expect(isAmbiguousOrderError(new ApiClientError(409, 'IDEMPOTENCY_KEY_IN_PROGRESS', 'busy'))).toBe(true);
    expect(shouldResetOrderIdempotencyKey(new ApiClientError(503, 'PAYMENT_ORDER_UNCERTAIN', 'wait'))).toBe(false);
    expect(shouldResetOrderIdempotencyKey(new ApiClientError(409, 'PAYMENT_ORDER_IN_PROGRESS', 'busy'))).toBe(false);
    expect(shouldResetOrderIdempotencyKey(new ApiClientError(409, 'IDEMPOTENCY_KEY_IN_PROGRESS', 'busy'))).toBe(false);
    // PAYMENT_ORDER_AMBIGUOUS requires manual reconciliation: preserve key and classify separately!
    const ambiguousOrderErr = new ApiClientError(409, 'PAYMENT_ORDER_AMBIGUOUS', 'dup');
    expect(shouldResetOrderIdempotencyKey(ambiguousOrderErr)).toBe(false);
    expect(isManualReconciliationOrderError(ambiguousOrderErr)).toBe(true);
    expect(isManualReconciliationOrderError(new ApiClientError(409, 'PAYMENT_ORDER_IN_PROGRESS', 'busy'))).toBe(false);
    expect(isManualReconciliationOrderError(new ApiClientError(503, 'PAYMENT_ORDER_UNCERTAIN', 'wait'))).toBe(false);
    expect(isManualReconciliationOrderError(new ApiClientError(422, 'PAYMENT_ORDER_FAILED', 'rejected'))).toBe(false);

    expect(resolveOrderIdempotencyKey(key1, genKey)).toBe('order-key-1');
    expect(counter).toBe(1);

    // Definitive PAYMENT_ORDER_FAILED allows a fresh key
    const failedOrderErr = new ApiClientError(422, 'PAYMENT_ORDER_FAILED', 'rejected');
    expect(shouldResetOrderIdempotencyKey(failedOrderErr)).toBe(true);
    const key2 = resolveOrderIdempotencyKey(null, genKey);
    expect(key2).toBe('order-key-2');

    // IDEMPOTENCY_KEY_CONFLICT also resets the key so next explicit attempt generates a fresh key
    const conflictErr = new ApiClientError(409, 'IDEMPOTENCY_KEY_CONFLICT', 'conflict');
    expect(shouldResetOrderIdempotencyKey(conflictErr)).toBe(true);
    const key3 = resolveOrderIdempotencyKey(null, genKey);
    expect(key3).toBe('order-key-3');

    // PAYMENT_CONFIG_ERROR (HTTP 500) happens before any PaymentAttempt or provider call;
    // it must NOT be treated as ambiguous reconciliation.
    const configErr = new ApiClientError(
      500,
      'PAYMENT_CONFIG_ERROR',
      'RAZORPAY_KEY_ID is not configured.',
    );
    expect(isAmbiguousOrderError(configErr)).toBe(false);
    expect(shouldResetOrderIdempotencyKey(configErr)).toBe(true);
  });

  it('ignores stale booking responses after navigating to another booking or unmounting', async () => {
    const tracker = createBookingRequestTracker();
    tracker.enterBooking('booking-A');

    let displayedBooking: string | null = null;
    let resolveA!: (id: string) => void;
    const tokenA = tracker.captureToken();
    const pendingA = new Promise<string>((r) => {
      resolveA = r;
    }).then((id) => {
      if (!tracker.isCurrentBooking(tokenA)) return;
      displayedBooking = id;
    });

    tracker.enterBooking('booking-B');
    const tokenB = tracker.captureToken();
    if (tracker.isCurrentBooking(tokenB)) {
      displayedBooking = 'booking-B';
    }

    resolveA('booking-A');
    await pendingA;
    expect(displayedBooking).toBe('booking-B');

    // Unmount invalidates booking B as well
    tracker.enterBooking(undefined);
    expect(tracker.isCurrentBooking(tokenB)).toBe(false);
  });

  it('invalidates older refresh loads for the same booking and across navigation', () => {
    const tracker = createBookingRequestTracker();
    tracker.enterBooking('booking-A');

    const load1 = tracker.beginLoad();
    const load2 = tracker.beginLoad();

    // Older refresh for the same booking must be discarded
    expect(tracker.isCurrentLoad(load1)).toBe(false);
    expect(tracker.isCurrentLoad(load2)).toBe(true);

    // Navigating to booking B invalidates booking A's latest load
    tracker.enterBooking('booking-B');
    expect(tracker.isCurrentLoad(load2)).toBe(false);

    const loadB = tracker.beginLoad();
    expect(tracker.isCurrentLoad(loadB)).toBe(true);

    // Unmount invalidates booking B's load
    tracker.enterBooking(undefined);
    expect(tracker.isCurrentLoad(loadB)).toBe(false);
  });

  it('closes only the Razorpay instance owned by the cleaning-up booking epoch', () => {
    const closeA = vi.fn();
    const closeB = vi.fn();
    const tokenA = { epoch: 1, bookingId: 'booking-A' };
    const tokenB = { epoch: 2, bookingId: 'booking-B' };

    const activeB = { token: tokenB, instance: { close: closeB } };

    // Cleanup of booking A must NOT close booking B's newer instance
    const afterStaleCleanup = closeOwnedRazorpayInstance(activeB, tokenA);
    expect(closeB).not.toHaveBeenCalled();
    expect(afterStaleCleanup).toBe(activeB);

    // Cleanup of booking A closes booking A's own instance and clears the ref slot
    const activeA = { token: tokenA, instance: { close: closeA } };
    const afterOwnedCleanup = closeOwnedRazorpayInstance(activeA, tokenA);
    expect(closeA).toHaveBeenCalledTimes(1);
    expect(afterOwnedCleanup).toBeNull();

    // Closing an instance whose close() throws is swallowed safely and still clears the slot
    const throwing = {
      token: tokenA,
      instance: {
        close: () => {
          throw new Error('Already detached');
        },
      },
    };
    expect(closeOwnedRazorpayInstance(throwing, tokenA)).toBeNull();
  });

  it('matches loaded booking data strictly against the current route bookingId', () => {
    expect(doesBookingMatchRoute({ id: 'booking-A' }, 'booking-A')).toBe(true);
    expect(doesBookingMatchRoute({ id: 'booking-A' }, 'booking-B')).toBe(false);
    expect(doesBookingMatchRoute({ id: 'booking-A' }, undefined)).toBe(false);
    expect(doesBookingMatchRoute(null, 'booking-A')).toBe(false);
  });

  it('allows Proceed to Payment only when booking is PENDING_HOLD with a future expiresAt', () => {
    const now = Date.parse('2026-12-25T15:02:00.000Z');

    expect(
      canProceedToPayment({ status: 'PENDING_HOLD', expiresAt: '2026-12-25T15:05:00.000Z' }, now),
    ).toBe(true);
    expect(
      canProceedToPayment({ status: 'PENDING_HOLD', expiresAt: '2026-12-25T15:02:00.000Z' }, now),
    ).toBe(false);
    expect(
      canProceedToPayment({ status: 'PENDING_HOLD', expiresAt: '2026-12-25T15:01:00.000Z' }, now),
    ).toBe(false);
    expect(
      canProceedToPayment({ status: 'PENDING_HOLD', expiresAt: null }, now),
    ).toBe(false);
    expect(
      canProceedToPayment({ status: 'CONFIRMED', expiresAt: '2026-12-25T15:05:00.000Z' }, now),
    ).toBe(false);
    expect(
      canProceedToPayment({ status: 'EXPIRED', expiresAt: '2026-12-25T15:05:00.000Z' }, now),
    ).toBe(false);
    expect(
      canProceedToPayment({ status: 'CANCELLED', expiresAt: '2026-12-25T15:05:00.000Z' }, now),
    ).toBe(false);
  });

  it('builds Razorpay checkout options from backend values without callback_url and preserves order on dismiss', () => {
    const onSuccess = vi.fn();
    const onDismiss = vi.fn();

    const options = buildRazorpayCheckoutOptions({
      checkout: {
        keyId: 'rzp_test_public_only',
        orderId: 'order_backend_123',
        amountMinor: 250000,
        currencyCode: 'INR',
      },
      description: 'Chamber Jazz Night — Stagecraft',
      customer: { name: 'Aarav', email: 'aarav@example.com' },
      onSuccess,
      onDismiss,
    });

    expect(options.key).toBe('rzp_test_public_only');
    expect(options.order_id).toBe('order_backend_123');
    expect(options.amount).toBe(250000);
    expect(options.currency).toBe('INR');
    expect(options.prefill).toEqual({ name: 'Aarav', email: 'aarav@example.com' });
    expect('callback_url' in options).toBe(false);

    // Dismissal invokes onDismiss callback without releasing any hold or mutating options
    options.modal?.ondismiss?.();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('preserves exact verification payload across ambiguous verification errors', async () => {
    const payload = extractVerifyPayload({
      razorpay_order_id: 'order_1',
      razorpay_payment_id: 'pay_1',
      razorpay_signature: 'sig_1',
    });

    expect(isAmbiguousVerifyError(new TypeError('network dropped'))).toBe(true);
    expect(isAmbiguousVerifyError(new ApiClientError(503, 'PAYMENT_VERIFICATION_UNAVAILABLE', 'retry'))).toBe(true);
    expect(isAmbiguousVerifyError(new ApiClientError(400, 'INVALID_PAYMENT_SIGNATURE', 'bad'))).toBe(false);

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('network dropped'))
      .mockResolvedValueOnce(
        jsonResponse({
          outcome: 'CONFIRMED',
          booking: { id: 'booking-1', status: 'CONFIRMED', totalMinor: 250000, currencyCode: 'INR', confirmedAt: null },
          paymentTransaction: { id: 'tx-1', providerPaymentId: 'pay_1', amountMinor: 250000, currencyCode: 'INR', status: 'CAPTURED', capturedAt: null },
        }),
      );

    await expect(verifyCheckoutPaymentApi('booking-1', payload)).rejects.toThrow(TypeError);
    const retryRes = await verifyCheckoutPaymentApi('booking-1', payload);
    expect(retryRes.outcome).toBe('CONFIRMED');
    expect(fetchSpy.mock.calls[0][1]?.body).toBe(fetchSpy.mock.calls[1][1]?.body);
  });

  it('derives confirmation states strictly from backend booking and nested transaction data', () => {
    const makeAttempt = (transactions: CustomerBookingDetailDto['paymentAttempts'][number]['transactions']) => [
      {
        id: 'att-1',
        provider: 'RAZORPAY' as const,
        providerOrderId: 'order_1',
        amountMinor: 250000,
        currencyCode: 'INR',
        status: 'ORDER_CREATED' as const,
        failureCode: null,
        failureDescription: null,
        createdAt: '2026-12-25T15:00:00.000Z',
        updatedAt: '2026-12-25T15:00:00.000Z',
        transactions,
      },
    ];

    const txBase = {
      id: 'tx-1',
      providerPaymentId: 'pay_1',
      amountMinor: 250000,
      currencyCode: 'INR',
      failureCode: null,
      failureDescription: null,
      capturedAt: null,
      createdAt: '2026-12-25T15:01:00.000Z',
      updatedAt: '2026-12-25T15:01:00.000Z',
    };

    expect(
      deriveConfirmationViewState(makeBaseBooking({ status: 'CONFIRMED', paymentAttempts: makeAttempt([{ ...txBase, status: 'CAPTURED' }]) })).kind,
    ).toBe('CONFIRMED');

    expect(
      deriveConfirmationViewState(
        makeBaseBooking({
          status: 'CONFIRMED',
          paymentAttempts: makeAttempt([
            { ...txBase, id: 'tx-1', providerPaymentId: 'pay_1', status: 'CAPTURED' },
            { ...txBase, id: 'tx-2', providerPaymentId: 'pay_2', status: 'CAPTURED' },
          ]),
        }),
      ).kind,
    ).toBe('CONFIRMED_DUPLICATE_CAPTURE');

    // AUTHORIZED is NOT treated as confirmation
    expect(
      deriveConfirmationViewState(makeBaseBooking({ status: 'PENDING_HOLD', paymentAttempts: makeAttempt([{ ...txBase, status: 'AUTHORIZED' }]) })).kind,
    ).toBe('PENDING_AUTHORIZED');

    expect(
      deriveConfirmationViewState(makeBaseBooking({ status: 'PENDING_HOLD', paymentAttempts: makeAttempt([{ ...txBase, status: 'FAILED', failureDescription: 'Declined' }]) })).kind,
    ).toBe('PENDING_FAILED');

    expect(
      deriveConfirmationViewState(makeBaseBooking({ status: 'EXPIRED', paymentAttempts: makeAttempt([{ ...txBase, status: 'CAPTURED' }]) })).kind,
    ).toBe('EXPIRED_WITH_CAPTURE');

    expect(
      deriveConfirmationViewState(makeBaseBooking({ status: 'EXPIRED', paymentAttempts: [] })).kind,
    ).toBe('EXPIRED');

    expect(
      deriveConfirmationViewState(makeBaseBooking({ status: 'CANCELLED', paymentAttempts: [] })).kind,
    ).toBe('CANCELLED');
  });

  it('calls DELETE /api/bookings/:bookingId/hold with Authorization and AbortSignal', async () => {
    const controller = new AbortController();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({
        booking: { id: 'booking-1', status: 'CANCELLED' },
        releasedSeatCount: 2,
      }),
    );

    const res = await releaseBookingHoldApi('booking-1', controller.signal);
    expect(res).toEqual({
      booking: { id: 'booking-1', status: 'CANCELLED' },
      releasedSeatCount: 2,
    });

    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/bookings/booking-1/hold');
    expect(init?.method).toBe('DELETE');
    expect(init?.signal).toBe(controller.signal);
    expect((init?.headers as Headers).get('Authorization')).toBe('Bearer customer-jwt');
  });

  it('propagates typed ApiClientError when hold release is rejected (409, 403, 404)', async () => {
    const cases = [
      {
        status: 409,
        error: 'CONFIRMED_BOOKING_IMMUTABLE',
        message: 'Confirmed bookings cannot be cancelled in the MVP.',
      },
      {
        status: 403,
        error: 'FORBIDDEN',
        message: 'You do not have permission to release this booking.',
      },
      {
        status: 404,
        error: 'BOOKING_NOT_FOUND',
        message: 'Booking not found.',
      },
    ];

    for (const errCase of cases) {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        jsonResponse({ error: errCase.error, message: errCase.message }, errCase.status),
      );
      await expect(releaseBookingHoldApi('booking-1')).rejects.toMatchObject({
        name: 'ApiClientError',
        status: errCase.status,
        code: errCase.error,
        message: errCase.message,
      } satisfies Partial<ApiClientError>);
    }
  });

  it('allows hold release only for PENDING_HOLD without PENDING_AUTHORIZED and shows ticket pass only for confirmed bookings', () => {
    expect(canReleaseHold({ status: 'PENDING_HOLD' }, 'PENDING_HOLD')).toBe(true);
    expect(canReleaseHold({ status: 'PENDING_HOLD' }, 'PENDING_FAILED')).toBe(true);

    // Never allow release during PENDING_AUTHORIZED or on terminal states
    expect(canReleaseHold({ status: 'PENDING_HOLD' }, 'PENDING_AUTHORIZED')).toBe(false);
    expect(canReleaseHold({ status: 'CONFIRMED' }, 'CONFIRMED')).toBe(false);
    expect(canReleaseHold({ status: 'CONFIRMED' }, 'CONFIRMED_DUPLICATE_CAPTURE')).toBe(false);
    expect(canReleaseHold({ status: 'EXPIRED' }, 'EXPIRED')).toBe(false);
    expect(canReleaseHold({ status: 'EXPIRED' }, 'EXPIRED_WITH_CAPTURE')).toBe(false);
    expect(canReleaseHold({ status: 'CANCELLED' }, 'CANCELLED')).toBe(false);

    // Printable ticket pass is strictly for confirmed bookings
    expect(isTicketPassView('CONFIRMED')).toBe(true);
    expect(isTicketPassView('CONFIRMED_DUPLICATE_CAPTURE')).toBe(true);
    expect(isTicketPassView('PENDING_HOLD')).toBe(false);
    expect(isTicketPassView('PENDING_AUTHORIZED')).toBe(false);
    expect(isTicketPassView('PENDING_FAILED')).toBe(false);
    expect(isTicketPassView('EXPIRED')).toBe(false);
    expect(isTicketPassView('EXPIRED_WITH_CAPTURE')).toBe(false);
    expect(isTicketPassView('CANCELLED')).toBe(false);
  });
});
