import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Calendar, MapPin, RefreshCw } from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import { fetchPublicEventBySlug } from '../../lib/eventsApi';
import { formatEventDate, formatShowTime } from '../../lib/format';
import {
  attachShowtimeRealtime,
  createShowtimeSocket,
  type RealtimeConnectionStatus,
} from '../../lib/realtimeClient';
import { createSeatHoldApi, fetchShowSeatsApi, generateHoldIdempotencyKey } from '../../lib/showsApi';
import type { PublicEventDto } from '../../types/events';
import type { HoldBookingDto, PublicShowSeatsResponse } from '../../types/shows';
import { useAuth } from '../auth/AuthContext';
import { BookingSummaryRail } from './BookingSummaryRail';
import { SeatLegend } from './SeatLegend';
import { SeatMapCanvas } from './SeatMapCanvas';
import {
  computeRemainingMs,
  createShowtimeRequestTracker,
  isDefinitiveHoldRejection,
  mapShowSeatsToMapData,
  MAX_SEATS_PER_HOLD,
  resolvePendingHoldAttempt,
  toggleSeatSelection,
  type PendingHoldAttempt,
} from './seatMapUtils';
import type { SeatNode } from './types';

export function SeatMapPage() {
  const { slug, showId } = useParams<{ slug: string; showId: string }>();
  const { user, isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [event, setEvent] = useState<PublicEventDto | null>(null);
  const [seatsResponse, setSeatsResponse] = useState<PublicShowSeatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [selectedSeatIds, setSelectedSeatIds] = useState<string[]>([]);
  const [limitWarning, setLimitWarning] = useState(false);
  const [holdError, setHoldError] = useState<string | null>(null);
  const [isHoldAmbiguous, setIsHoldAmbiguous] = useState(false);
  const [isSubmittingHold, setIsSubmittingHold] = useState(false);
  const [activeHold, setActiveHold] = useState<HoldBookingDto | null>(null);
  const [remainingMs, setRemainingMs] = useState(0);
  const [realtimeStatus, setRealtimeStatus] =
    useState<RealtimeConnectionStatus>('connecting');

  // Ref guard prevents duplicate concurrent submissions even on rapid double-clicks.
  const submittingHoldRef = useRef(false);
  // Retains { showId, sortedSeatIds, signature, idempotencyKey } across ambiguous retries.
  const pendingHoldRef = useRef<PendingHoldAttempt | null>(null);
  // Tracks active showtime epoch & hold request ID to ignore stale async responses.
  const requestTrackerRef = useRef(createShowtimeRequestTracker());

  // Invalidate prior showtime requests and reset showtime-specific UI state when showId changes.
  useEffect(() => {
    const tracker = requestTrackerRef.current;
    tracker.enterShowtime(showId);
    pendingHoldRef.current = null;
    submittingHoldRef.current = false;
    setIsSubmittingHold(false);
    setIsHoldAmbiguous(false);
    setSelectedSeatIds([]);
    setActiveHold(null);
    setRemainingMs(0);
    setHoldError(null);
    setLimitWarning(false);
    setSeatsResponse(null);
    setRealtimeStatus('connecting');

    return () => {
      tracker.enterShowtime(undefined);
      pendingHoldRef.current = null;
      submittingHoldRef.current = false;
    };
  }, [showId]);

  const refreshSeatAvailability = useCallback(
    async (signal?: AbortSignal) => {
      if (!showId) return;
      const refreshToken = requestTrackerRef.current.captureRefreshToken();
      try {
        const latestSeats = await fetchShowSeatsApi(showId, signal);
        if (!requestTrackerRef.current.isLatestRefresh(refreshToken)) {
          return;
        }
        setSeatsResponse(latestSeats);
        // While an ambiguous hold outcome is pending retry, preserve selectedSeatIds
        // so the customer can safely retry the exact same request.
        if (!pendingHoldRef.current) {
          const availableSet = new Set(
            latestSeats.seats.filter((s) => s.status === 'AVAILABLE').map((s) => s.seatId),
          );
          setSelectedSeatIds((prev) => prev.filter((id) => availableSet.has(id)));
        }
      } catch (err: unknown) {
        if (isAbortError(err)) return;
        if (!requestTrackerRef.current.isLatestRefresh(refreshToken)) {
          return;
        }
        if (err instanceof ApiClientError && err.status === 404) {
          setNotFound(true);
        }
      }
    },
    [showId],
  );

  // Initial load of event metadata + live PostgreSQL seat availability.
  useEffect(() => {
    if (!slug || !showId) {
      setNotFound(true);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    // Separate guards: event details & initial load use showtime scope;
    // seat availability additionally requires being the latest refresh.
    const loadToken = requestTrackerRef.current.captureShowtimeToken();
    const initialSeatsToken = requestTrackerRef.current.captureRefreshToken();
    setLoading(true);
    setNotFound(false);
    setErrorMessage(null);

    Promise.all([
      fetchPublicEventBySlug(slug, controller.signal),
      fetchShowSeatsApi(showId, controller.signal),
    ])
      .then(([eventRes, seatsRes]) => {
        if (!requestTrackerRef.current.isCurrentShowtime(loadToken)) return;
        setEvent(eventRes.event);
        if (requestTrackerRef.current.isLatestRefresh(initialSeatsToken)) {
          setSeatsResponse(seatsRes);
        }
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        if (!requestTrackerRef.current.isCurrentShowtime(loadToken)) return;
        if (err instanceof ApiClientError && err.status === 404) {
          setNotFound(true);
          setLoading(false);
          return;
        }
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load live seat availability right now.';
        setErrorMessage(msg);
        setLoading(false);
      });

    return () => controller.abort();
  }, [slug, showId, reloadKey]);

  // Subscribe to public Socket.IO room `show:${showtimeId}` for live invalidation events.
  // Never sends JWT tokens and never mutates seat state directly from socket payloads.
  useEffect(() => {
    if (!slug || !showId || loading || notFound || errorMessage || !event) {
      return;
    }

    // Prevent stale subscriptions during navigation before matching event metadata loads.
    if (event.slug !== slug || !event.showtimes.some((s) => s.id === showId)) {
      return;
    }

    const showtimeToken = requestTrackerRef.current.captureShowtimeToken();
    const socket = createShowtimeSocket();

    return attachShowtimeRealtime({
      socket,
      showtimeId: showId,
      onStatusChange: setRealtimeStatus,
      onRefresh: () => {
        void refreshSeatAvailability();
      },
      isCurrent: () => requestTrackerRef.current.isCurrentShowtime(showtimeToken),
    });
  }, [slug, showId, loading, notFound, errorMessage, event, refreshSeatAvailability]);

  // Refresh availability when the user returns to this browser tab.
  useEffect(() => {
    if (!showId || loading || notFound) return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void refreshSeatAvailability();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [showId, loading, notFound, refreshSeatAvailability]);

  // Absolute-timestamp countdown for active hold (safe against background-tab throttling).
  useEffect(() => {
    if (!activeHold) {
      setRemainingMs(0);
      return;
    }

    const expiresAt = activeHold.expiresAt;
    const updateCountdown = () => {
      const nextRemaining = computeRemainingMs(expiresAt);
      setRemainingMs(nextRemaining);
      if (nextRemaining <= 0) {
        setActiveHold(null);
        setHoldError('Your seat hold expired. Availability has been refreshed.');
        void refreshSeatAvailability();
      }
    };

    updateCountdown();
    const interval = window.setInterval(updateCountdown, 1000);
    document.addEventListener('visibilitychange', updateCountdown);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', updateCountdown);
    };
  }, [activeHold, refreshSeatAvailability]);

  const showtime = event?.showtimes.find((s) => s.id === showId) ?? null;

  const seatMap = useMemo(
    () => (seatsResponse ? mapShowSeatsToMapData(seatsResponse) : null),
    [seatsResponse],
  );

  if (loading) {
    return (
      <PageShell>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-6">
          <div className="h-16 w-1/2 bg-[var(--sc-bg-subtle)] animate-pulse" />
          <div className="h-96 w-full bg-[var(--sc-bg-subtle)] animate-pulse" />
        </div>
      </PageShell>
    );
  }

  if (errorMessage) {
    return (
      <PageShell>
        <div className="max-w-xl mx-auto px-4 py-20 text-center space-y-4">
          <AlertCircle className="w-8 h-8 text-[var(--sc-accent)] mx-auto" />
          <h1 className="font-editorial text-3xl">Could not load showtime</h1>
          <p className="text-sm text-[var(--sc-ink-secondary)]">{errorMessage}</p>
          <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
            <RefreshCw className="w-4 h-4" /> Retry
          </Button>
        </div>
      </PageShell>
    );
  }

  if (notFound || !event || !showtime || !seatMap) {
    return (
      <PageShell>
        <div className="max-w-3xl mx-auto px-4 py-20 text-center">
          <h1 className="font-editorial text-4xl">Showtime not found</h1>
          <p className="mt-2 text-sm text-[var(--sc-ink-secondary)]">
            This showtime may have passed, closed, or does not exist.
          </p>
          <Link to="/" className="inline-block mt-6">
            <Button variant="secondary">Return to Programme</Button>
          </Link>
        </div>
      </PageShell>
    );
  }

  const heldByMeSeatIds = activeHold ? activeHold.items.map((item) => item.seatId) : [];
  const selectedSeats = seatMap.seats.filter((s) => selectedSeatIds.includes(s.id));
  const heldSeats = seatMap.seats.filter((s) => heldByMeSeatIds.includes(s.id));

  const handleToggleSeat = (seat: SeatNode) => {
    if (activeHold || isSubmittingHold || isHoldAmbiguous) return;
    setHoldError(null);
    const { nextSelectedIds, limitReached } = toggleSeatSelection(
      selectedSeatIds,
      seat,
      MAX_SEATS_PER_HOLD,
    );
    setSelectedSeatIds(nextSelectedIds);
    setLimitWarning(limitReached);
  };

  const handleRemoveSeat = (seatId: string) => {
    if (activeHold || isSubmittingHold || isHoldAmbiguous) return;
    setLimitWarning(false);
    setHoldError(null);
    setSelectedSeatIds((prev) => prev.filter((id) => id !== seatId));
  };

  const handleClearAll = () => {
    if (activeHold || isSubmittingHold || isHoldAmbiguous) return;
    setLimitWarning(false);
    setHoldError(null);
    setSelectedSeatIds([]);
  };

  const handleHoldClick = async () => {
    if (!isAuthenticated || user?.role !== 'CUSTOMER') {
      navigate('/login', {
        state: { from: `${location.pathname}${location.search}` },
      });
      return;
    }

    if (selectedSeatIds.length === 0 || submittingHoldRef.current || activeHold) {
      return;
    }

    // Preserve the exact same key and sorted seatIds if retrying an ambiguous attempt.
    const attempt =
      pendingHoldRef.current && isHoldAmbiguous
        ? pendingHoldRef.current
        : resolvePendingHoldAttempt(
            pendingHoldRef.current,
            showtime.id,
            selectedSeatIds,
            generateHoldIdempotencyKey,
          );
    pendingHoldRef.current = attempt;

    const holdToken = requestTrackerRef.current.beginHoldRequest();
    submittingHoldRef.current = true;
    setIsSubmittingHold(true);
    setHoldError(null);
    setLimitWarning(false);

    try {
      const response = await createSeatHoldApi({
        showId: attempt.showId,
        seatIds: attempt.sortedSeatIds,
        idempotencyKey: attempt.idempotencyKey,
      });

      // Ignore stale response if user navigated to another showtime while in flight.
      if (!requestTrackerRef.current.isActiveHoldRequest(holdToken)) {
        return;
      }

      // Resolved cleanly: clear pending key and restore normal state.
      pendingHoldRef.current = null;
      setIsHoldAmbiguous(false);
      setActiveHold(response.booking);
      setRemainingMs(computeRemainingMs(response.booking.expiresAt));
      setSelectedSeatIds([]);
      await refreshSeatAvailability();
    } catch (err: unknown) {
      // Ignore stale error if user navigated to another showtime while in flight.
      if (!requestTrackerRef.current.isActiveHoldRequest(holdToken)) {
        return;
      }

      if (err instanceof ApiClientError && err.status === 401) {
        navigate('/login', {
          state: { from: `${location.pathname}${location.search}` },
        });
        return;
      }

      if (isDefinitiveHoldRejection(err)) {
        const apiErr = err as ApiClientError;
        pendingHoldRef.current = null;
        setIsHoldAmbiguous(false);

        if (apiErr.code === 'SHOWTIME_NOT_FOUND') {
          setNotFound(true);
          return;
        }
        if (apiErr.code === 'SEATS_UNAVAILABLE' || apiErr.code === 'SEATS_NOT_IN_SHOWTIME') {
          setHoldError(
            'One or more selected seats were just taken. Availability has been refreshed.',
          );
          await refreshSeatAvailability();
          return;
        }
        setHoldError(apiErr.message);
        return;
      }

      // Ambiguous outcome (network failure, timeout/abort, 5xx, IDEMPOTENCY_KEY_IN_PROGRESS):
      // keep pendingHoldRef so the retry sends the exact same Idempotency-Key & payload.
      setIsHoldAmbiguous(true);
      setHoldError(
        err instanceof ApiClientError && err.code === 'IDEMPOTENCY_KEY_IN_PROGRESS'
          ? 'Your previous hold request is still finishing. Click Retry Hold to safely check its status.'
          : "We couldn't confirm whether your hold succeeded. Click Retry Hold to safely retry the same seats.",
      );
    } finally {
      // Only the request that still owns the active showtime's submission state may unlock it.
      if (requestTrackerRef.current.finishHoldRequest(holdToken)) {
        submittingHoldRef.current = false;
        setIsSubmittingHold(false);
      }
    }
  };

  return (
    <PageShell activeCity={event.venue.city}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-6">
        {/* Top Context Bar */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[var(--sc-border-hairline)] pb-5">
          <div>
            <Link
              to={`/events/${event.slug}`}
              className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)] mb-2"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Event
            </Link>
            <h1 className="font-editorial text-3xl sm:text-4xl text-[var(--sc-ink-primary)]">
              {event.title}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[var(--sc-ink-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[var(--sc-accent)]" />
                {event.venue.name}, {event.venue.city}
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono">
                <Calendar className="w-3.5 h-3.5" />
                {formatEventDate(showtime.startsAt)} • {formatShowTime(showtime.startsAt)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 self-start md:self-auto">
            <span
              role="status"
              aria-live="polite"
              title={
                realtimeStatus === 'connected'
                  ? 'Live seat updates are connected'
                  : realtimeStatus === 'connecting'
                    ? 'Connecting to live seat updates'
                    : 'Live updates temporarily unavailable — use Refresh seats anytime'
              }
              className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)] px-2.5 py-1 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]"
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full ${
                  realtimeStatus === 'connected'
                    ? 'bg-emerald-600'
                    : realtimeStatus === 'connecting'
                      ? 'bg-[var(--sc-ink-muted)] animate-pulse'
                      : 'bg-[var(--sc-accent)]'
                }`}
              />
              {realtimeStatus === 'connected'
                ? 'Live'
                : realtimeStatus === 'connecting'
                  ? 'Connecting'
                  : 'Reconnecting'}
            </span>

            <Button
              variant="secondary"
              size="sm"
              onClick={() => void refreshSeatAvailability()}
            >
              <RefreshCw className="w-3.5 h-3.5" /> Refresh seats
            </Button>
          </div>
        </div>

        {/* Hold Conflict / Error Banner */}
        {holdError && (
          <div
            role="alert"
            className="p-3.5 border border-[var(--sc-accent)] bg-[var(--sc-accent)]/5 text-xs text-[var(--sc-ink-primary)] flex items-center gap-2.5"
          >
            <AlertCircle className="w-4 h-4 text-[var(--sc-accent)] shrink-0" />
            <span>{holdError}</span>
          </div>
        )}

        {/* Max-Seat Limit Warning */}
        {limitWarning && (
          <div
            role="alert"
            className="p-3.5 border border-[var(--sc-accent)] bg-[var(--sc-accent-soft)] text-xs text-[var(--sc-ink-primary)] flex items-center gap-2.5"
          >
            <AlertCircle className="w-4 h-4 text-[var(--sc-accent)] shrink-0" />
            <span>
              Maximum <strong>{MAX_SEATS_PER_HOLD} seats</strong> can be selected in a single reservation. Deselect a seat to choose another.
            </span>
          </div>
        )}

        {/* Empty Inventory State */}
        {seatMap.seats.length === 0 ? (
          <div className="p-12 border border-dashed border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] text-center space-y-3">
            <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
              No seats available for this showtime
            </h2>
            <p className="text-sm text-[var(--sc-ink-secondary)]">
              Seat inventory has not been published for this performance yet.
            </p>
            <Button variant="secondary" onClick={() => void refreshSeatAvailability()}>
              <RefreshCw className="w-4 h-4" /> Check again
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-8 space-y-4">
              <SeatLegend />
              <SeatMapCanvas
                seatMap={seatMap}
                selectedSeatIds={selectedSeatIds}
                heldByMeSeatIds={heldByMeSeatIds}
                onToggleSeat={handleToggleSeat}
              />
            </div>

            <div className="lg:col-span-4">
              <BookingSummaryRail
                selectedSeats={selectedSeats}
                heldSeats={heldSeats}
                maxSeats={MAX_SEATS_PER_HOLD}
                isAuthenticated={isAuthenticated && user?.role === 'CUSTOMER'}
                isSubmittingHold={isSubmittingHold}
                isHoldAmbiguous={isHoldAmbiguous}
                activeHold={activeHold}
                remainingMs={remainingMs}
                onRemoveSeat={handleRemoveSeat}
                onClearAll={handleClearAll}
                onHoldClick={() => void handleHoldClick()}
              />
            </div>
          </div>
        )}
      </div>
    </PageShell>
  );
}
