import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  Clock,
  CreditCard,
  MapPin,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import { formatEventDate, formatINR, formatShowTime } from '../../lib/format';
import type {
  CustomerBookingDetailDto,
  RazorpayCheckoutConfigDto,
  VerifyPaymentPayload,
} from '../../types/payments';
import { useAuth } from '../auth/AuthContext';
import { computeRemainingMs, formatCountdown } from '../seat-map/seatMapUtils';
import {
  canProceedToPayment,
  closeOwnedRazorpayInstance,
  createBookingRequestTracker,
  doesBookingMatchRoute,
  extractVerifyPayload,
  isAmbiguousOrderError,
  isAmbiguousVerifyError,
  isManualReconciliationOrderError,
  resolveOrderIdempotencyKey,
  shouldResetOrderIdempotencyKey,
  type BookingRequestToken,
} from './checkoutUtils';
import {
  createPaymentOrderApi,
  fetchBookingDetailsApi,
  generatePaymentOrderIdempotencyKey,
  verifyCheckoutPaymentApi,
} from './paymentsApi';
import {
  buildRazorpayCheckoutOptions,
  loadRazorpayCheckoutScript,
  type RazorpayInstance,
} from './razorpayCheckout';

export function CheckoutPage() {
  const { bookingId } = useParams<{ bookingId: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [booking, setBooking] = useState<CustomerBookingDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [remainingMs, setRemainingMs] = useState(0);
  const [checkoutConfig, setCheckoutConfig] = useState<RazorpayCheckoutConfigDto | null>(null);
  const [paymentMessage, setPaymentMessage] = useState<string | null>(null);
  const [paymentTone, setPaymentTone] = useState<'error' | 'info'>('info');
  const [isOpeningCheckout, setIsOpeningCheckout] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [hasPendingVerification, setHasPendingVerification] = useState(false);
  const [isAuthorizedPending, setIsAuthorizedPending] = useState(false);
  const [isOrderAmbiguous, setIsOrderAmbiguous] = useState(false);
  const [scriptLoadFailed, setScriptLoadFailed] = useState(false);

  // One pending order Idempotency-Key per booking; retained across ambiguous failures.
  const pendingOrderKeyRef = useRef<string | null>(null);
  // Preserves exact 3 Razorpay callback fields if verification fails ambiguously.
  const pendingVerificationRef = useRef<VerifyPaymentPayload | null>(null);
  // Prevents opening a second Razorpay modal while one is already open.
  const isModalOpenRef = useRef(false);
  // Retains the active Razorpay Checkout instance alongside its owning booking token.
  const activeRazorpayRef = useRef<{
    token: BookingRequestToken;
    instance: RazorpayInstance;
  } | null>(null);
  // Scopes async responses to the currently active bookingId (and guards unmount).
  const bookingTrackerRef = useRef(createBookingRequestTracker());

  // Reset per-booking refs, close the old booking's Razorpay modal if still open,
  // and invalidate stale async responses when bookingId changes or unmounts.
  useEffect(() => {
    const tracker = bookingTrackerRef.current;
    tracker.enterBooking(bookingId);
    const activeToken = tracker.captureToken();

    pendingOrderKeyRef.current = null;
    pendingVerificationRef.current = null;
    isModalOpenRef.current = false;
    setBooking(null);
    setErrorMessage(null);
    setRemainingMs(0);
    setLoading(true);
    setCheckoutConfig(null);
    setHasPendingVerification(false);
    setIsAuthorizedPending(false);
    setIsOrderAmbiguous(false);
    setIsOpeningCheckout(false);
    setIsVerifying(false);
    setPaymentMessage(null);
    setScriptLoadFailed(false);

    return () => {
      // 1. Invalidate the old booking tracker BEFORE closing Razorpay so any
      // synchronous onDismiss callback fired by close() is ignored.
      tracker.enterBooking(undefined);
      // 2. Only close the Razorpay instance owned by this effect's booking epoch;
      // never close a newer booking's instance.
      activeRazorpayRef.current = closeOwnedRazorpayInstance(
        activeRazorpayRef.current,
        activeToken,
      );
      // 3. Clear pending order and verification refs.
      pendingOrderKeyRef.current = null;
      pendingVerificationRef.current = null;
      // 4. Reset the modal-open guard.
      isModalOpenRef.current = false;
    };
  }, [bookingId]);

  const loadBooking = useCallback(
    async (signal?: AbortSignal) => {
      if (!bookingId) {
        setErrorMessage('Invalid booking ID.');
        setLoading(false);
        return;
      }

      const token = bookingTrackerRef.current.captureToken();
      try {
        const res = await fetchBookingDetailsApi(bookingId, signal);
        if (!bookingTrackerRef.current.isCurrentBooking(token)) return;
        setBooking(res.booking);
        if (res.booking.expiresAt) {
          setRemainingMs(computeRemainingMs(res.booking.expiresAt));
        }
        setErrorMessage(null);
      } catch (err: unknown) {
        if (isAbortError(err) || !bookingTrackerRef.current.isCurrentBooking(token)) return;
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load booking details right now.';
        setErrorMessage(msg);
      } finally {
        if (bookingTrackerRef.current.isCurrentBooking(token)) {
          setLoading(false);
        }
      }
    },
    [bookingId],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void loadBooking(controller.signal);
    return () => controller.abort();
  }, [loadBooking, reloadKey]);

  // Absolute-timestamp hold expiry countdown.
  useEffect(() => {
    if (!booking || booking.status !== 'PENDING_HOLD' || !booking.expiresAt) {
      setRemainingMs(0);
      return;
    }

    const expiresAt = booking.expiresAt;
    const tick = () => {
      const next = computeRemainingMs(expiresAt);
      setRemainingMs(next);
      if (next <= 0) {
        void loadBooking();
      }
    };

    tick();
    const timer = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [booking, loadBooking]);

  const runVerification = useCallback(
    async (payload: VerifyPaymentPayload) => {
      if (!bookingId) return;

      const token = bookingTrackerRef.current.captureToken();
      const exactPayload = extractVerifyPayload(payload);
      pendingVerificationRef.current = exactPayload;
      setHasPendingVerification(true);
      setIsVerifying(true);
      setPaymentTone('info');
      setPaymentMessage('Verifying payment with Stagecraft…');

      try {
        const result = await verifyCheckoutPaymentApi(bookingId, exactPayload);
        if (!bookingTrackerRef.current.isCurrentBooking(token)) return;

        pendingVerificationRef.current = null;
        setHasPendingVerification(false);

        if (
          result.outcome === 'CONFIRMED' ||
          result.outcome === 'ALREADY_CONFIRMED' ||
          result.outcome === 'DUPLICATE_CAPTURE_REFUND_PENDING'
        ) {
          navigate(`/bookings/${bookingId}`, { replace: true });
          return;
        }

        if (result.outcome === 'PAYMENT_PENDING_CAPTURE') {
          setIsAuthorizedPending(true);
          setPaymentTone('info');
          setPaymentMessage(
            'Your payment is authorized and awaiting capture. Your booking will confirm automatically once captured.',
          );
          await loadBooking();
          return;
        }

        if (result.outcome === 'LATE_CAPTURE_REFUND_PENDING') {
          navigate(`/bookings/${bookingId}`, { replace: true });
          return;
        }

        // PAYMENT_FAILED (402) — keep existing order reusable while hold remains valid.
        setPaymentTone('error');
        setPaymentMessage(
          result.message ?? 'Payment failed. You can retry while your hold remains active.',
        );
        await loadBooking();
      } catch (err: unknown) {
        if (!bookingTrackerRef.current.isCurrentBooking(token)) return;

        if (isAmbiguousVerifyError(err)) {
          // Keep exact callback payload in pendingVerificationRef so Retry Verification
          // sends the exact same 3 fields without starting a second payment.
          setHasPendingVerification(true);
          setPaymentTone('error');
          setPaymentMessage(
            "We couldn't confirm your payment verification yet. Click Retry Verification to check safely — do not pay again.",
          );
          await loadBooking();
          return;
        }

        // Definitive rejection (e.g., 400 invalid signature / mismatch)
        pendingVerificationRef.current = null;
        setHasPendingVerification(false);
        setPaymentTone('error');
        setPaymentMessage(
          err instanceof ApiClientError
            ? err.message
            : 'Payment verification failed.',
        );
        await loadBooking();
      } finally {
        if (bookingTrackerRef.current.isCurrentBooking(token)) {
          setIsVerifying(false);
        }
      }
    },
    [bookingId, loadBooking, navigate],
  );

  const openRazorpayModal = useCallback(
    async (
      config: RazorpayCheckoutConfigDto,
      targetBooking: Pick<CustomerBookingDetailDto, 'status' | 'expiresAt' | 'event'>,
    ) => {
      if (isModalOpenRef.current) {
        return;
      }

      const token = bookingTrackerRef.current.captureToken();
      if (!canProceedToPayment(targetBooking)) {
        setRemainingMs(0);
        setPaymentTone('error');
        setPaymentMessage('This seat hold has expired and cannot be paid.');
        void loadBooking();
        return;
      }

      setScriptLoadFailed(false);
      isModalOpenRef.current = true;
      try {
        const RazorpayCtor = await loadRazorpayCheckoutScript();
        if (!bookingTrackerRef.current.isCurrentBooking(token)) {
          return;
        }

        // Recheck hold expiry immediately before opening Razorpay after script loading.
        if (!canProceedToPayment(targetBooking)) {
          isModalOpenRef.current = false;
          setRemainingMs(0);
          setPaymentTone('error');
          setPaymentMessage('This seat hold has expired and cannot be paid.');
          void loadBooking();
          return;
        }

        const instance = new RazorpayCtor(
          buildRazorpayCheckoutOptions({
            checkout: config,
            description: `${targetBooking.event.title} — Stagecraft`,
            customer: user ? { name: user.name, email: user.email } : undefined,
            onSuccess: (response) => {
              if (!bookingTrackerRef.current.isCurrentBooking(token)) return;
              isModalOpenRef.current = false;
              if (activeRazorpayRef.current?.token === token) {
                activeRazorpayRef.current = null;
              }
              if (response.razorpay_order_id !== config.orderId) {
                setPaymentTone('error');
                setPaymentMessage(
                  'Payment callback order ID did not match the expected order.',
                );
                return;
              }
              void runVerification(response);
            },
            onDismiss: () => {
              if (!bookingTrackerRef.current.isCurrentBooking(token)) return;
              isModalOpenRef.current = false;
              if (activeRazorpayRef.current?.token === token) {
                activeRazorpayRef.current = null;
              }
              // Preserve the active hold and existing Razorpay order so the customer can reopen checkout.
              setPaymentTone('info');
              setPaymentMessage(
                'Checkout closed. Your seats remain held until the timer expires — click Pay with Razorpay to continue.',
              );
            },
          }),
        );

        instance.on('payment.failed', (evt) => {
          if (!bookingTrackerRef.current.isCurrentBooking(token)) return;
          // Do NOT clear isModalOpenRef here: Razorpay Checkout may stay open
          // so the customer can retry another payment method inside the modal.
          const desc =
            evt.error?.description ?? 'Payment failed. Please try another payment method.';
          setPaymentTone('error');
          setPaymentMessage(`${desc} Your hold remains active until the timer expires.`);
        });

        activeRazorpayRef.current = { token, instance };
        instance.open();
      } catch (err: unknown) {
        if (!bookingTrackerRef.current.isCurrentBooking(token)) return;
        isModalOpenRef.current = false;
        if (activeRazorpayRef.current?.token === token) {
          activeRazorpayRef.current = null;
        }
        setScriptLoadFailed(true);
        setPaymentTone('error');
        setPaymentMessage(
          err instanceof Error
            ? err.message
            : 'Failed to load Razorpay Checkout. Please retry.',
        );
      }
    },
    [loadBooking, runVerification, user],
  );

  const handleProceedToPay = async () => {
    if (
      !doesBookingMatchRoute(booking, bookingId) ||
      !booking ||
      isOpeningCheckout ||
      isVerifying ||
      isOrderAmbiguous ||
      isModalOpenRef.current
    ) {
      return;
    }

    // Never initiate another payment while a previous verification is unresolved.
    if (pendingVerificationRef.current) {
      await runVerification(pendingVerificationRef.current);
      return;
    }

    if (!canProceedToPayment(booking)) {
      setRemainingMs(0);
      setPaymentTone('error');
      setPaymentMessage('This seat hold has expired and cannot be paid.');
      void loadBooking();
      return;
    }

    const token = bookingTrackerRef.current.captureToken();

    // Reuse existing ORDER_CREATED Razorpay order when reopening checkout.
    if (checkoutConfig) {
      setIsOpeningCheckout(true);
      try {
        await openRazorpayModal(checkoutConfig, booking);
      } finally {
        if (bookingTrackerRef.current.isCurrentBooking(token)) {
          setIsOpeningCheckout(false);
        }
      }
      return;
    }

    const idempotencyKey = resolveOrderIdempotencyKey(
      pendingOrderKeyRef.current,
      generatePaymentOrderIdempotencyKey,
    );
    pendingOrderKeyRef.current = idempotencyKey;

    setIsOpeningCheckout(true);
    setPaymentMessage(null);

    try {
      const orderRes = await createPaymentOrderApi(booking.id, idempotencyKey);
      if (!bookingTrackerRef.current.isCurrentBooking(token)) return;

      pendingOrderKeyRef.current = null;
      setCheckoutConfig(orderRes.checkout);

      // Recheck hold expiry after order creation before attempting to open Razorpay.
      if (!canProceedToPayment(booking)) {
        setRemainingMs(0);
        setPaymentTone('error');
        setPaymentMessage('This seat hold has expired and cannot be paid.');
        void loadBooking();
        return;
      }

      await openRazorpayModal(orderRes.checkout, booking);
    } catch (err: unknown) {
      if (!bookingTrackerRef.current.isCurrentBooking(token)) return;

      if (shouldResetOrderIdempotencyKey(err)) {
        // Definitive PAYMENT_ORDER_FAILED, IDEMPOTENCY_KEY_CONFLICT, or PAYMENT_CONFIG_ERROR:
        // clear key so the next explicit attempt generates a fresh idempotency key.
        pendingOrderKeyRef.current = null;
        setPaymentTone('error');
        setPaymentMessage(
          err instanceof ApiClientError && err.code === 'IDEMPOTENCY_KEY_CONFLICT'
            ? 'Previous payment request key conflicted. Please click Pay with Razorpay again to start a fresh attempt.'
            : err instanceof ApiClientError && err.code === 'PAYMENT_CONFIG_ERROR'
              ? 'Online payments are not currently configured on the server. Please try again later.'
              : err instanceof ApiClientError
                ? err.message
                : 'Unable to create payment order. Please try again.',
        );
        return;
      }

      if (isManualReconciliationOrderError(err)) {
        // PAYMENT_ORDER_AMBIGUOUS: preserve pendingOrderKeyRef and stop further
        // payment-order attempts until reconciled manually.
        setIsOrderAmbiguous(true);
        setPaymentTone('error');
        setPaymentMessage(
          'Your payment order status is ambiguous and requires manual reconciliation. Do not attempt to create another order — please check your booking status.',
        );
        return;
      }

      if (isAmbiguousOrderError(err)) {
        // Preserve pendingOrderKeyRef so retrying sends the exact same Idempotency-Key.
        setPaymentTone('error');
        setPaymentMessage(
          'Payment order creation is still being confirmed. Click Pay with Razorpay again to safely reconcile.',
        );
        return;
      }

      if (err instanceof ApiClientError && err.code === 'PAYMENT_ATTEMPT_ALREADY_PROGRESSED') {
        setPaymentTone('info');
        setPaymentMessage('A payment for this booking is already in progress. Refreshing status…');
        await loadBooking();
        return;
      }

      setPaymentTone('error');
      setPaymentMessage(
        err instanceof ApiClientError ? err.message : 'Unable to start payment right now.',
      );
      await loadBooking();
    } finally {
      if (bookingTrackerRef.current.isCurrentBooking(token)) {
        setIsOpeningCheckout(false);
      }
    }
  };

  if (loading || (booking !== null && !doesBookingMatchRoute(booking, bookingId))) {
    return (
      <PageShell>
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-12 space-y-6">
          <div className="h-12 w-1/2 bg-[var(--sc-bg-subtle)] animate-pulse" />
          <div className="h-72 w-full bg-[var(--sc-bg-subtle)] animate-pulse" />
        </div>
      </PageShell>
    );
  }

  if (errorMessage || !doesBookingMatchRoute(booking, bookingId) || !booking) {
    return (
      <PageShell>
        <div className="max-w-xl mx-auto px-4 py-20 text-center space-y-4">
          <AlertCircle className="w-8 h-8 text-[var(--sc-accent)] mx-auto" />
          <h1 className="font-editorial text-3xl text-[var(--sc-ink-primary)]">
            Could not load checkout
          </h1>
          <p className="text-sm text-[var(--sc-ink-secondary)]">
            {errorMessage ?? 'Booking not found.'}
          </p>
          <div className="flex items-center justify-center gap-3">
            <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
              <RefreshCw className="w-4 h-4" /> Retry
            </Button>
            <Link to="/">
              <Button variant="primary">Programme</Button>
            </Link>
          </div>
        </div>
      </PageShell>
    );
  }

  const isPayable = booking.status === 'PENDING_HOLD' && remainingMs > 0;
  const isLowTime = isPayable && remainingMs <= 60_000;

  return (
    <PageShell activeCity={booking.event.venueCity}>
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-6">
        <Link
          to={`/events/${booking.event.slug}/shows/${booking.showtime.id}/seats`}
          className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)]"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Seats
        </Link>

        <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 sm:p-8 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-[var(--sc-border-hairline)] pb-5">
            <div>
              <p className="text-[11px] font-mono uppercase tracking-[0.16em] text-[var(--sc-accent)]">
                Secure Checkout
              </p>
              <h1 className="font-editorial text-3xl sm:text-4xl text-[var(--sc-ink-primary)] mt-1">
                {booking.event.title}
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[var(--sc-ink-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-[var(--sc-accent)]" />
                  {booking.event.venueName}, {booking.event.venueCity}
                </span>
                <span className="inline-flex items-center gap-1.5 font-mono">
                  <Calendar className="w-3.5 h-3.5" />
                  {formatEventDate(booking.showtime.startsAt)} •{' '}
                  {formatShowTime(booking.showtime.startsAt)}
                </span>
              </div>
            </div>

            {isPayable && (
              <div
                className={`px-3.5 py-2 border flex items-center gap-2 self-start ${
                  isLowTime
                    ? 'border-[var(--sc-accent)] bg-[var(--sc-accent)]/5 text-[var(--sc-accent)]'
                    : 'border-[var(--sc-border-strong)] bg-[var(--sc-bg-subtle)] text-[var(--sc-ink-primary)]'
                }`}
              >
                <Clock className="w-4 h-4 shrink-0" />
                <span className="font-mono text-base font-semibold tabular-nums">
                  {formatCountdown(remainingMs)}
                </span>
              </div>
            )}
          </div>

          {/* Seat List */}
          <div className="space-y-3">
            <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
              Held Seats ({booking.items.length})
            </p>
            <ul className="divide-y divide-[var(--sc-border-hairline)] border border-[var(--sc-border-hairline)]">
              {booking.items.map((item) => (
                <li
                  key={item.showSeatId}
                  className="px-4 py-3 flex items-center justify-between text-sm"
                >
                  <div>
                    <span className="font-mono font-semibold text-[var(--sc-ink-primary)]">
                      Row {item.rowLabel} • Seat {item.seatNumber}
                    </span>
                    <span className="ml-2 text-xs text-[var(--sc-ink-secondary)]">
                      {item.section}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums text-[var(--sc-ink-primary)]">
                    {formatINR(item.priceMinor)}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {/* Total */}
          <div className="flex items-baseline justify-between border-t border-[var(--sc-border-hairline)] pt-5">
            <span className="text-sm text-[var(--sc-ink-secondary)]">Total due (INR)</span>
            <span className="font-mono text-2xl font-semibold text-[var(--sc-ink-primary)] tabular-nums">
              {formatINR(booking.totalMinor)}
            </span>
          </div>

          {/* Payment Message */}
          {paymentMessage && (
            <div
              role={paymentTone === 'error' ? 'alert' : 'status'}
              className={`p-3.5 border text-sm flex items-start gap-2.5 ${
                paymentTone === 'error'
                  ? 'border-[var(--sc-accent)]/50 bg-[var(--sc-accent)]/5 text-[var(--sc-ink-primary)]'
                  : 'border-[var(--sc-border-strong)] bg-[var(--sc-bg-subtle)] text-[var(--sc-ink-primary)]'
              }`}
            >
              <AlertCircle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  paymentTone === 'error'
                    ? 'text-[var(--sc-accent)]'
                    : 'text-[var(--sc-ink-primary)]'
                }`}
              />
              <span>{paymentMessage}</span>
            </div>
          )}

          {/* Non-payable booking states */}
          {!isPayable ? (
            <div className="p-4 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] space-y-3">
              <p className="text-sm font-medium text-[var(--sc-ink-primary)]">
                {booking.status === 'CONFIRMED'
                  ? 'This booking is already confirmed.'
                  : booking.status === 'EXPIRED'
                    ? 'This seat hold has expired and cannot be paid.'
                    : 'This booking was cancelled and cannot be paid.'}
              </p>
              <div className="flex flex-wrap gap-3">
                <Link to={`/bookings/${booking.id}`}>
                  <Button variant="primary">View Booking Status</Button>
                </Link>
                <Link to="/">
                  <Button variant="secondary">Return to Programme</Button>
                </Link>
              </div>
            </div>
          ) : hasPendingVerification ? (
            <div className="space-y-3">
              <Button
                variant="accent"
                size="lg"
                disabled={isVerifying}
                onClick={() => {
                  if (pendingVerificationRef.current) {
                    void runVerification(pendingVerificationRef.current);
                  }
                }}
                className="w-full"
              >
                <RefreshCw className="w-4 h-4" />
                <span>{isVerifying ? 'Verifying…' : 'Retry Verification'}</span>
              </Button>
              <Link to={`/bookings/${booking.id}`} className="block text-center">
                <Button variant="secondary" size="sm" className="w-full">
                  Check Booking Status
                </Button>
              </Link>
            </div>
          ) : isAuthorizedPending || isOrderAmbiguous ? (
            <div className="space-y-3">
              <Link to={`/bookings/${booking.id}`} className="block">
                <Button variant="primary" size="lg" className="w-full">
                  View Booking Status
                </Button>
              </Link>
            </div>
          ) : (
            <div className="space-y-3">
              <Button
                variant="accent"
                size="lg"
                disabled={isOpeningCheckout || isVerifying}
                onClick={() => void handleProceedToPay()}
                className="w-full"
              >
                <CreditCard className="w-4 h-4" />
                <span>
                  {isOpeningCheckout
                    ? 'Preparing Razorpay Checkout…'
                    : isVerifying
                      ? 'Verifying payment…'
                      : scriptLoadFailed
                        ? 'Retry Loading Checkout'
                        : 'Pay with Razorpay'}
                </span>
              </Button>
              <p className="text-[11px] font-mono text-[var(--sc-ink-muted)] flex items-center justify-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5" />
                Server-verified Razorpay Checkout • Amounts derived from PostgreSQL
              </p>
            </div>
          )}
        </div>
      </div>
    </PageShell>
  );
}
