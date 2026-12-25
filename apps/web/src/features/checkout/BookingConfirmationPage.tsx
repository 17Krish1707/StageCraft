import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Clock,
  MapPin,
  Printer,
  RefreshCw,
  Ticket,
  Trash2,
  XCircle,
} from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import { formatEventDate, formatINR, formatShowTime } from '../../lib/format';
import type { CustomerBookingDetailDto } from '../../types/payments';
import {
  canProceedToPayment,
  canReleaseHold,
  createBookingRequestTracker,
  deriveConfirmationViewState,
  doesBookingMatchRoute,
  isTicketPassView,
} from './checkoutUtils';
import { fetchBookingDetailsApi, releaseBookingHoldApi } from './paymentsApi';

export function BookingConfirmationPage() {
  const { bookingId } = useParams<{ bookingId: string }>();

  const [booking, setBooking] = useState<CustomerBookingDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Manual hold release state
  const [showReleaseConfirm, setShowReleaseConfirm] = useState(false);
  const [isReleasing, setIsReleasing] = useState(false);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [releaseNotice, setReleaseNotice] = useState<string | null>(null);

  // Scopes initial loads, manual refreshes, and hold releases to the active booking.
  const bookingTrackerRef = useRef(createBookingRequestTracker());
  const manualRefreshControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const tracker = bookingTrackerRef.current;
    tracker.enterBooking(bookingId);
    setBooking(null);
    setErrorMessage(null);
    setLoading(true);
    setRefreshing(false);
    setShowReleaseConfirm(false);
    setIsReleasing(false);
    setReleaseError(null);
    setReleaseNotice(null);

    return () => {
      tracker.enterBooking(undefined);
      manualRefreshControllerRef.current?.abort();
      manualRefreshControllerRef.current = null;
    };
  }, [bookingId]);

  const loadBooking = useCallback(
    async (signal?: AbortSignal) => {
      if (!bookingId) {
        setErrorMessage('Invalid booking ID.');
        setLoading(false);
        setRefreshing(false);
        return;
      }

      const loadToken = bookingTrackerRef.current.beginLoad();
      try {
        const res = await fetchBookingDetailsApi(bookingId, signal);
        if (!bookingTrackerRef.current.isCurrentLoad(loadToken)) return;
        setBooking(res.booking);
        setErrorMessage(null);
      } catch (err: unknown) {
        if (isAbortError(err) || !bookingTrackerRef.current.isCurrentLoad(loadToken)) return;
        setErrorMessage(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load booking status right now.',
        );
      } finally {
        if (bookingTrackerRef.current.isCurrentLoad(loadToken)) {
          setLoading(false);
          setRefreshing(false);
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
  }, [loadBooking]);

  const handleRefresh = () => {
    manualRefreshControllerRef.current?.abort();
    const controller = new AbortController();
    manualRefreshControllerRef.current = controller;
    setRefreshing(true);
    void loadBooking(controller.signal);
  };

  const handlePrintTicket = () => {
    window.print();
  };

  const handleConfirmReleaseHold = async () => {
    if (!bookingId || !booking || isReleasing) return;

    const token = bookingTrackerRef.current.captureToken();
    setIsReleasing(true);
    setReleaseError(null);

    try {
      const result = await releaseBookingHoldApi(bookingId);
      if (!bookingTrackerRef.current.isCurrentBooking(token)) return;

      setShowReleaseConfirm(false);
      const count = result.releasedSeatCount;
      setReleaseNotice(
        result.booking.status === 'EXPIRED'
          ? 'This hold had already expired. Booking status has been updated.'
          : count > 0
            ? `Hold released. ${count} ${count === 1 ? 'seat has' : 'seats have'} been returned to availability.`
            : 'Hold released. Booking status has been updated.',
      );

      // Re-fetch authoritative booking details from PostgreSQL.
      await loadBooking();
    } catch (err: unknown) {
      if (!bookingTrackerRef.current.isCurrentBooking(token)) return;

      const message =
        err instanceof ApiClientError
          ? err.message
          : 'Unable to release your hold right now. Please try again.';
      setReleaseError(message);

      // On 409 (e.g., concurrently confirmed by webhook), sync UI with backend truth.
      if (err instanceof ApiClientError && err.status === 409) {
        setShowReleaseConfirm(false);
        await loadBooking();
      }
    } finally {
      if (bookingTrackerRef.current.isCurrentBooking(token)) {
        setIsReleasing(false);
      }
    }
  };

  if (loading || (booking !== null && !doesBookingMatchRoute(booking, bookingId))) {
    return (
      <PageShell>
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-12 space-y-6">
          <div className="h-12 w-1/2 bg-[var(--sc-bg-subtle)] animate-pulse" />
          <div className="h-64 w-full bg-[var(--sc-bg-subtle)] animate-pulse" />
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
            Could not load booking
          </h1>
          <p className="text-sm text-[var(--sc-ink-secondary)]">
            {errorMessage ?? 'Booking not found.'}
          </p>
          <div className="flex items-center justify-center gap-3">
            <Button variant="secondary" onClick={handleRefresh}>
              <RefreshCw className="w-4 h-4" /> Retry
            </Button>
            <Link to="/">
              <Button variant="primary">Return to Programme</Button>
            </Link>
          </div>
        </div>
      </PageShell>
    );
  }

  const viewState = deriveConfirmationViewState(booking);
  const showTicketPass = isTicketPassView(viewState.kind);
  const allowHoldRelease = canReleaseHold(booking, viewState.kind);

  let eyebrow = 'Booking Status';
  let heading = 'Booking Summary';
  let description = '';
  let icon = <Clock className="w-7 h-7 text-[var(--sc-ink-primary)]" />;

  switch (viewState.kind) {
    case 'CONFIRMED':
      eyebrow = 'Confirmed';
      heading = 'Your seats are confirmed';
      description = 'Payment was independently verified and recorded by Stagecraft.';
      icon = <CheckCircle2 className="w-7 h-7 text-[var(--sc-accent)]" />;
      break;
    case 'CONFIRMED_DUPLICATE_CAPTURE':
      eyebrow = 'Confirmed • Duplicate Payment Detected';
      heading = 'Your seats are confirmed';
      description =
        'Your booking is confirmed. A duplicate captured payment was detected and recovery is being handled.';
      icon = <CheckCircle2 className="w-7 h-7 text-[var(--sc-accent)]" />;
      break;
    case 'PENDING_AUTHORIZED':
      eyebrow = 'Payment Processing';
      heading = 'Awaiting payment capture';
      description =
        'Your payment is authorized but not yet captured. This booking is not confirmed until capture completes.';
      icon = <Clock className="w-7 h-7 text-[var(--sc-ink-primary)]" />;
      break;
    case 'PENDING_FAILED':
      eyebrow = 'Payment Failed';
      heading = 'Payment was not completed';
      description =
        viewState.latestTransaction?.failureDescription ??
        'The payment attempt failed. You can retry payment while your hold remains active.';
      icon = <XCircle className="w-7 h-7 text-[var(--sc-accent)]" />;
      break;
    case 'PENDING_HOLD':
      eyebrow = 'Hold Active';
      heading = 'Complete payment to confirm';
      description = 'Your seats are temporarily held. Complete checkout before the hold expires.';
      icon = <Clock className="w-7 h-7 text-[var(--sc-ink-primary)]" />;
      break;
    case 'EXPIRED_WITH_CAPTURE':
      eyebrow = 'Hold Expired • Payment Recovery';
      heading = 'Booking could not be confirmed';
      description =
        'Payment was captured after the hold was no longer available. Payment recovery is being handled.';
      icon = <AlertCircle className="w-7 h-7 text-[var(--sc-accent)]" />;
      break;
    case 'EXPIRED':
      eyebrow = 'Expired';
      heading = 'Your seat hold expired';
      description = 'No payment was captured for this booking.';
      icon = <XCircle className="w-7 h-7 text-[var(--sc-ink-muted)]" />;
      break;
    case 'CANCELLED':
      eyebrow = 'Cancelled';
      heading = 'Booking hold cancelled';
      description = 'This reservation hold was released and is no longer active.';
      icon = <XCircle className="w-7 h-7 text-[var(--sc-ink-muted)]" />;
      break;
  }

  return (
    <PageShell activeCity={booking.event.venueCity}>
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-8 sm:py-12 print:p-0 print:max-w-none space-y-6 print:space-y-0">
        {/* Status Banner (hidden when printing a confirmed ticket pass) */}
        <div
          className={`flex items-start justify-between gap-4 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-5 sm:p-6 ${
            showTicketPass ? 'print:hidden' : ''
          }`}
        >
          <div className="space-y-1.5">
            <div className="flex items-center gap-2.5">
              {icon}
              <p className="text-[11px] font-mono uppercase tracking-[0.16em] text-[var(--sc-accent)]">
                {eyebrow}
              </p>
            </div>
            <h1 className="font-editorial text-3xl sm:text-4xl text-[var(--sc-ink-primary)]">
              {heading}
            </h1>
            <p className="text-sm text-[var(--sc-ink-secondary)] leading-relaxed">
              {description}
            </p>
          </div>

          <Button
            variant="secondary"
            size="sm"
            disabled={refreshing}
            onClick={handleRefresh}
            className="shrink-0 print:hidden"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{refreshing ? 'Checking…' : 'Refresh'}</span>
          </Button>
        </div>

        {/* Release Status Notices */}
        {releaseNotice && (
          <div
            role="status"
            className="border border-[var(--sc-border-strong)] bg-[var(--sc-bg-subtle)] px-4 py-3 text-sm text-[var(--sc-ink-primary)] flex items-start gap-2.5 print:hidden"
          >
            <CheckCircle2 className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
            <span>{releaseNotice}</span>
          </div>
        )}

        {releaseError && (
          <div
            role="alert"
            className="border border-[var(--sc-accent)] bg-[var(--sc-accent-soft)] px-4 py-3 text-sm text-[var(--sc-ink-primary)] flex items-start gap-2.5 print:hidden"
          >
            <AlertCircle className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
            <span>{releaseError}</span>
          </div>
        )}

        {/* Main Card: Editorial Ticket Pass for confirmed bookings, or Booking Summary otherwise */}
        {showTicketPass ? (
          <article
            aria-label="Event Ticket Pass"
            className="sc-ticket-pass border border-[var(--sc-ink-primary)] bg-[var(--sc-bg-paper)] overflow-hidden"
          >
            {/* Ticket Masthead */}
            <div className="bg-[var(--sc-bg-ink)] text-[var(--sc-ink-inverse)] px-6 sm:px-8 py-5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-baseline gap-3">
                <span className="font-editorial text-2xl sm:text-3xl tracking-tight">
                  Stagecraft
                </span>
                <span className="text-[10px] font-mono uppercase tracking-[0.18em] text-[var(--sc-ink-inverse)]/75 border-l border-[var(--sc-ink-inverse)]/30 pl-3">
                  Official Ticket Pass
                </span>
              </div>

              <div className="inline-flex items-center gap-2 border border-[var(--sc-ink-inverse)]/35 px-3 py-1 text-[11px] font-mono uppercase tracking-[0.16em]">
                <Ticket className="w-3.5 h-3.5 text-[var(--sc-accent)]" />
                <span>
                  Admit {booking.items.length}
                </span>
              </div>
            </div>

            {/* Ticket Body */}
            <div className="p-6 sm:p-8 space-y-6">
              <div className="space-y-3">
                <p className="text-[11px] font-mono uppercase tracking-[0.16em] text-[var(--sc-accent)]">
                  {booking.event.category}
                </p>
                <h2 className="font-editorial text-3xl sm:text-5xl leading-[1.05] text-[var(--sc-ink-primary)]">
                  {booking.event.title}
                </h2>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-[var(--sc-border-hairline)]">
                <div className="space-y-1">
                  <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                    Venue
                  </p>
                  <p className="inline-flex items-start gap-1.5 text-sm font-medium text-[var(--sc-ink-primary)]">
                    <MapPin className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
                    <span>
                      {booking.event.venueName}, {booking.event.venueCity}
                    </span>
                  </p>
                </div>

                <div className="space-y-1">
                  <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                    Date &amp; Time
                  </p>
                  <p className="inline-flex items-start gap-1.5 text-sm font-mono font-medium text-[var(--sc-ink-primary)]">
                    <Calendar className="w-4 h-4 text-[var(--sc-ink-primary)] shrink-0 mt-0.5" />
                    <span>
                      {formatEventDate(booking.showtime.startsAt)} •{' '}
                      {formatShowTime(booking.showtime.startsAt)}
                    </span>
                  </p>
                </div>
              </div>

              {/* Seats List */}
              <div className="space-y-2.5 pt-2">
                <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                  Reserved Seats ({booking.items.length})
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
                        <span className="ml-2.5 text-xs text-[var(--sc-ink-secondary)]">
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
            </div>

            {/* Perforated Tear Line */}
            <div className="border-t-2 border-dashed border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)]/70 px-6 sm:px-8 py-5 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="space-y-1">
                <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                  Booking Reference
                </p>
                <p className="font-mono text-xs sm:text-sm font-semibold text-[var(--sc-ink-primary)] break-all">
                  {booking.id}
                </p>
                {booking.confirmedAt && (
                  <p className="text-[11px] font-mono text-[var(--sc-ink-secondary)]">
                    Confirmed {formatEventDate(booking.confirmedAt)} •{' '}
                    {formatShowTime(booking.confirmedAt)}
                  </p>
                )}
              </div>

              <div className="sm:text-right shrink-0">
                <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                  Total Paid (INR)
                </p>
                <p className="font-mono text-2xl font-semibold text-[var(--sc-ink-primary)] tabular-nums">
                  {formatINR(booking.totalMinor)}
                </p>
              </div>
            </div>
          </article>
        ) : (
          <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 sm:p-8 space-y-6">
            {/* Event & Showtime */}
            <div className="space-y-1.5">
              <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
                {booking.event.title}
              </h2>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[var(--sc-ink-secondary)]">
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
              <p className="text-xs font-mono text-[var(--sc-ink-muted)] pt-1">
                Booking ID: {booking.id}
              </p>
            </div>

            {/* Seats */}
            <div className="space-y-2">
              <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Seats ({booking.items.length})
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
              <span className="text-sm text-[var(--sc-ink-secondary)]">Total (INR)</span>
              <span className="font-mono text-2xl font-semibold text-[var(--sc-ink-primary)] tabular-nums">
                {formatINR(booking.totalMinor)}
              </span>
            </div>
          </div>
        )}

        {/* Payment Transactions (always preserved on screen, excluded when printing ticket pass) */}
        {viewState.allTransactions.length > 0 && (
          <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 sm:p-8 space-y-3 print:hidden">
            <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
              Payment History
            </p>
            <ul className="divide-y divide-[var(--sc-border-hairline)] border border-[var(--sc-border-hairline)] text-xs">
              {viewState.allTransactions.map((tx) => (
                <li
                  key={tx.id}
                  className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="font-mono text-[var(--sc-ink-secondary)]">
                    {tx.providerPaymentId}
                  </span>
                  <div className="flex items-center gap-3">
                    <span className="font-mono tabular-nums text-[var(--sc-ink-primary)]">
                      {formatINR(tx.amountMinor)}
                    </span>
                    <span className="font-mono uppercase tracking-wider px-2 py-0.5 border border-[var(--sc-border-hairline)] text-[var(--sc-ink-primary)]">
                      {tx.status}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Inline Hold Release Confirmation Panel (never rendered for CONFIRMED or PENDING_AUTHORIZED) */}
        {allowHoldRelease && showReleaseConfirm && (
          <div
            role="region"
            aria-label="Confirm hold release"
            className="border border-[var(--sc-accent)] bg-[var(--sc-bg-paper)] p-5 sm:p-6 space-y-4 print:hidden"
          >
            <div className="space-y-1">
              <p className="text-sm font-semibold text-[var(--sc-ink-primary)]">
                Release these held seats?
              </p>
              <p className="text-xs text-[var(--sc-ink-secondary)] leading-relaxed">
                Your reservation hold will be cancelled and other guests will immediately be able
                to select these seats.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Button
                variant="accent"
                size="sm"
                disabled={isReleasing}
                onClick={() => void handleConfirmReleaseHold()}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isReleasing ? 'Releasing Hold…' : 'Confirm Release'}</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={isReleasing}
                onClick={() => {
                  setShowReleaseConfirm(false);
                  setReleaseError(null);
                }}
              >
                Keep Hold
              </Button>
            </div>
          </div>
        )}

        {/* Actions (never printed) */}
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          {showTicketPass && (
            <Button variant="primary" onClick={handlePrintTicket}>
              <Printer className="w-4 h-4" />
              <span>Print / Save Ticket</span>
            </Button>
          )}
          {(viewState.kind === 'PENDING_FAILED' || viewState.kind === 'PENDING_HOLD') &&
            canProceedToPayment(booking) && (
              <Link to={`/bookings/${booking.id}/checkout`}>
                <Button variant="accent">Proceed to Payment</Button>
              </Link>
            )}
          {allowHoldRelease && !showReleaseConfirm && (
            <Button
              variant="secondary"
              disabled={isReleasing}
              onClick={() => {
                setReleaseError(null);
                setShowReleaseConfirm(true);
              }}
            >
              <Trash2 className="w-4 h-4" />
              <span>Release Hold</span>
            </Button>
          )}
          <Link to="/account/bookings">
            <Button variant="secondary">My Bookings</Button>
          </Link>
          <Link to="/">
            <Button variant="ghost">Return to Programme</Button>
          </Link>
        </div>
      </div>
    </PageShell>
  );
}
