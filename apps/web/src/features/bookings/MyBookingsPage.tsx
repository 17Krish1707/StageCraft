import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Calendar,
  Clock,
  MapPin,
  RefreshCw,
  Ticket,
} from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import { formatEventDate, formatINR, formatShowTime } from '../../lib/format';
import type {
  CustomerBookingListItemDto,
  CustomerBookingListPagination,
} from '../../types/bookings';
import { DEFAULT_BOOKINGS_PAGE_SIZE, fetchMyBookingsApi } from './bookingsApi';
import {
  canGoToNextPage,
  canGoToPreviousPage,
  createBookingsListRequestTracker,
  formatSeatCountLabel,
  getBookingActionMeta,
} from './bookingsUtils';

const INITIAL_PAGINATION: CustomerBookingListPagination = {
  page: 1,
  limit: DEFAULT_BOOKINGS_PAGE_SIZE,
  total: 0,
  totalPages: 0,
};

export function MyBookingsPage() {
  const [bookings, setBookings] = useState<CustomerBookingListItemDto[]>([]);
  const [pagination, setPagination] =
    useState<CustomerBookingListPagination>(INITIAL_PAGINATION);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const requestTrackerRef = useRef(createBookingsListRequestTracker());

  const loadBookings = useCallback(async (targetPage: number, signal: AbortSignal) => {
    const requestId = requestTrackerRef.current.beginRequest();
    setLoading(true);
    setErrorMessage(null);

    try {
      const response = await fetchMyBookingsApi({
        page: targetPage,
        limit: DEFAULT_BOOKINGS_PAGE_SIZE,
        signal,
      });

      if (!requestTrackerRef.current.isCurrent(requestId)) return;

      setBookings(response.bookings);
      setPagination(response.pagination);
    } catch (err: unknown) {
      if (isAbortError(err) || !requestTrackerRef.current.isCurrent(requestId)) return;

      setErrorMessage(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to load your bookings right now.',
      );
    } finally {
      if (requestTrackerRef.current.isCurrent(requestId)) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const tracker = requestTrackerRef.current;
    void loadBookings(page, controller.signal);

    return () => {
      tracker.invalidate();
      controller.abort();
    };
  }, [page, reloadKey, loadBookings]);

  const handleRetry = () => {
    setReloadKey((k) => k + 1);
  };

  const handlePreviousPage = () => {
    if (!canGoToPreviousPage(pagination)) return;
    setPage((current) => Math.max(1, current - 1));
  };

  const handleNextPage = () => {
    if (!canGoToNextPage(pagination)) return;
    setPage((current) => current + 1);
  };

  return (
    <PageShell>
      {/* Editorial Header */}
      <section className="border-b border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-12 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="space-y-2">
            <p className="text-[11px] font-mono uppercase tracking-[0.16em] text-[var(--sc-accent)]">
              Account • Reservations
            </p>
            <h1 className="font-editorial text-4xl sm:text-5xl leading-[1.06] text-[var(--sc-ink-primary)]">
              My Bookings
            </h1>
            <p className="text-sm text-[var(--sc-ink-secondary)]">
              Your reserved seats, active holds, and confirmed Stagecraft tickets.
            </p>
          </div>

          {!loading && !errorMessage && pagination.total > 0 && (
            <p className="text-xs font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)] tabular-nums shrink-0">
              {pagination.total} {pagination.total === 1 ? 'reservation' : 'reservations'}
            </p>
          )}
        </div>
      </section>

      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        {loading ? (
          <div className="space-y-4" aria-label="Loading bookings">
            {[1, 2, 3].map((slot) => (
              <div
                key={slot}
                className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-4"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="h-5 w-28 bg-[var(--sc-bg-subtle)] animate-pulse" />
                  <div className="h-4 w-44 bg-[var(--sc-bg-subtle)] animate-pulse" />
                </div>
                <div className="h-8 w-2/3 bg-[var(--sc-bg-subtle)] animate-pulse" />
                <div className="h-4 w-1/2 bg-[var(--sc-bg-subtle)] animate-pulse" />
                <div className="flex items-center justify-between pt-4 border-t border-[var(--sc-border-hairline)]">
                  <div className="h-5 w-28 bg-[var(--sc-bg-subtle)] animate-pulse" />
                  <div className="h-9 w-36 bg-[var(--sc-bg-subtle)] animate-pulse" />
                </div>
              </div>
            ))}
          </div>
        ) : errorMessage ? (
          <div
            role="alert"
            className="border border-[var(--sc-accent)] bg-[var(--sc-bg-paper)] p-10 text-center max-w-xl mx-auto space-y-4"
          >
            <AlertCircle className="w-7 h-7 text-[var(--sc-accent)] mx-auto" />
            <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
              Could not load your bookings
            </h2>
            <p className="text-sm text-[var(--sc-ink-secondary)]">{errorMessage}</p>
            <div className="flex items-center justify-center gap-3 pt-1">
              <Button variant="secondary" onClick={handleRetry}>
                <RefreshCw className="w-4 h-4" />
                <span>Retry</span>
              </Button>
              <Link to="/">
                <Button variant="primary">Browse Programme</Button>
              </Link>
            </div>
          </div>
        ) : bookings.length === 0 ? (
          <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-12 text-center max-w-xl mx-auto space-y-4">
            <Ticket className="w-8 h-8 text-[var(--sc-ink-muted)] mx-auto" strokeWidth={1.5} />
            <h2 className="font-editorial text-2xl sm:text-3xl text-[var(--sc-ink-primary)]">
              {pagination.total === 0
                ? 'No bookings yet'
                : 'No bookings on this page'}
            </h2>
            <p className="text-sm text-[var(--sc-ink-secondary)] leading-relaxed">
              {pagination.total === 0
                ? 'Explore upcoming concerts, theatre, and live performances in the Programme to reserve your seats.'
                : 'This page is beyond your available reservations. Return to the first page to view your bookings.'}
            </p>
            <div className="flex items-center justify-center gap-3 pt-2">
              {pagination.total > 0 && page > 1 && (
                <Button variant="secondary" onClick={() => setPage(1)}>
                  First Page
                </Button>
              )}
              <Link to="/">
                <Button variant="primary">
                  <span>Browse Programme</span>
                  <ArrowRight className="w-4 h-4" />
                </Button>
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            <ul className="space-y-4" aria-label="Booking reservations">
              {bookings.map((booking) => {
                const actionMeta = getBookingActionMeta(booking);

                return (
                  <li
                    key={booking.id}
                    className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 sm:p-7 space-y-5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <Badge tone={actionMeta.badgeTone}>{actionMeta.statusLabel}</Badge>
                      <span className="text-[11px] font-mono text-[var(--sc-ink-muted)] break-all">
                        Ref: {booking.id}
                      </span>
                    </div>

                    <div className="space-y-2">
                      <h2 className="font-editorial text-2xl sm:text-3xl leading-tight text-[var(--sc-ink-primary)]">
                        {booking.event.title}
                      </h2>
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[var(--sc-ink-secondary)]">
                        <span className="inline-flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-[var(--sc-accent)] shrink-0" />
                          {booking.event.venueName}, {booking.event.venueCity}
                        </span>
                        <span className="inline-flex items-center gap-1.5 font-mono">
                          <Calendar className="w-3.5 h-3.5 shrink-0" />
                          {formatEventDate(booking.showtime.startsAt)} •{' '}
                          {formatShowTime(booking.showtime.startsAt)}
                        </span>
                        <span className="inline-flex items-center gap-1.5 font-mono">
                          <Ticket className="w-3.5 h-3.5 shrink-0" />
                          {formatSeatCountLabel(booking.itemCount)}
                        </span>
                      </div>
                    </div>

                    {actionMeta.note && (
                      <div className="flex items-start gap-2 border-l-2 border-[var(--sc-border-strong)] bg-[var(--sc-bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--sc-ink-secondary)]">
                        <Clock className="w-3.5 h-3.5 text-[var(--sc-ink-muted)] shrink-0 mt-0.5" />
                        <p>{actionMeta.note}</p>
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-4 border-t border-[var(--sc-border-hairline)]">
                      <div className="flex items-baseline gap-2.5">
                        <span className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                          Total
                        </span>
                        <span className="font-mono text-xl font-semibold text-[var(--sc-ink-primary)] tabular-nums">
                          {formatINR(booking.totalMinor)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        {actionMeta.secondaryLabel && actionMeta.secondaryTo && (
                          <Link to={actionMeta.secondaryTo}>
                            <Button variant="secondary" size="sm">
                              {actionMeta.secondaryLabel}
                            </Button>
                          </Link>
                        )}
                        <Link to={actionMeta.primaryTo}>
                          <Button variant={actionMeta.primaryVariant} size="sm">
                            <span>{actionMeta.primaryLabel}</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </Button>
                        </Link>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            {pagination.totalPages > 1 && (
              <nav
                aria-label="Bookings pagination"
                className="flex items-center justify-between border-t border-[var(--sc-border-hairline)] pt-6"
              >
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canGoToPreviousPage(pagination)}
                  onClick={handlePreviousPage}
                >
                  Previous
                </Button>
                <span className="text-xs font-mono text-[var(--sc-ink-secondary)] tabular-nums">
                  Page {pagination.page} of {pagination.totalPages}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!canGoToNextPage(pagination)}
                  onClick={handleNextPage}
                >
                  Next
                </Button>
              </nav>
            )}
          </div>
        )}
      </div>
    </PageShell>
  );
}
