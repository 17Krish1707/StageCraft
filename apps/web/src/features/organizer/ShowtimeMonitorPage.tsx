import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import { formatEventDate, formatINR, formatShowTime } from '../../lib/format';
import {
  attachShowtimeRealtime,
  createShowtimeSocket,
  type RealtimeConnectionStatus,
} from '../../lib/realtimeClient';
import type { ShowtimeMonitorResponseDto, ShowtimeMonitorSeatDto } from '../../types/organizer';
import { fetchShowtimeMonitorApi } from './organizerApi';
import { OrganizerLayout } from './OrganizerLayout';
import {
  computeSvgBounds,
  createShowtimeMonitorRequestTracker,
  formatPercent,
  MONITOR_FALLBACK_POLL_MS,
  shouldPollShowtimeMonitor,
  shouldSubscribeShowtimeMonitor,
} from './organizerUtils';

function seatFill(seat: ShowtimeMonitorSeatDto): string {
  switch (seat.status) {
    case 'BOOKED':
      return '#c7c2b8';
    case 'HELD':
      return '#e8dfca';
    case 'AVAILABLE':
      return '#ffffff';
  }
}

function seatStroke(seat: ShowtimeMonitorSeatDto): string {
  if (seat.status === 'BOOKED') return '#8a857c';
  if (seat.status === 'HELD') return '#9c8a66';
  return seat.isAccessible ? '#1d4ed8' : '#141413';
}

function formatSyncTime(date: Date): string {
  return new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(date);
}

export function ShowtimeMonitorPage() {
  const { showId } = useParams<{ showId: string }>();

  const [monitor, setMonitor] = useState<ShowtimeMonitorResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [realtimeStatus, setRealtimeStatus] =
    useState<RealtimeConnectionStatus>('connecting');

  const requestTrackerRef = useRef(createShowtimeMonitorRequestTracker());
  const activeControllerRef = useRef<AbortController | null>(null);
  const isFetchingRef = useRef(false);

  const loadMonitor = useCallback(
    async (mode: 'initial' | 'background') => {
      if (!showId) {
        setErrorMessage('Invalid showtime ID.');
        setLoading(false);
        setIsRefreshing(false);
        return;
      }

      // Abort any older in-flight fetch before issuing a newer request.
      activeControllerRef.current?.abort();
      const controller = new AbortController();
      activeControllerRef.current = controller;

      const token = requestTrackerRef.current.beginRequest();
      isFetchingRef.current = true;

      if (mode === 'initial') {
        setLoading(true);
        setErrorMessage(null);
      } else {
        setIsRefreshing(true);
      }

      try {
        const res = await fetchShowtimeMonitorApi(showId, controller.signal);
        if (!requestTrackerRef.current.isCurrent(token)) return;
        setMonitor(res);
        setErrorMessage(null);
        setRefreshError(null);
        setLastSyncedAt(new Date());
      } catch (err: unknown) {
        if (isAbortError(err) || !requestTrackerRef.current.isCurrent(token)) return;
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load showtime monitor data.';
        if (mode === 'initial') {
          setErrorMessage(msg);
        } else {
          // Preserve existing valid monitor data on background refresh failures.
          setRefreshError(msg);
        }
      } finally {
        if (requestTrackerRef.current.isCurrent(token)) {
          isFetchingRef.current = false;
          setLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [showId],
  );

  // Scope requests to the active showId and reset cleanly on route change / unmount.
  useEffect(() => {
    const tracker = requestTrackerRef.current;
    tracker.enterShowtime(showId);
    setMonitor(null);
    setErrorMessage(null);
    setRefreshError(null);
    setLastSyncedAt(null);
    setIsRefreshing(false);
    setRealtimeStatus('connecting');
    isFetchingRef.current = false;

    void loadMonitor('initial');

    return () => {
      tracker.enterShowtime(undefined);
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      isFetchingRef.current = false;
    };
  }, [showId, loadMonitor]);

  // Derived strictly from the loaded showtime matching the current route.
  const loadedMonitorMatchesRoute =
    monitor !== null && Boolean(showId) && monitor.showtime.id === showId;

  const isRealtimeEligible =
    loadedMonitorMatchesRoute && shouldSubscribeShowtimeMonitor(monitor);

  // Reuse existing Socket.IO client & room subscription for eligible showtimes only.
  useEffect(() => {
    if (!showId || !isRealtimeEligible) {
      return;
    }

    const socket = createShowtimeSocket();
    const detach = attachShowtimeRealtime({
      socket,
      showtimeId: showId,
      onStatusChange: (status) => {
        setRealtimeStatus(status);
      },
      onRefresh: () => {
        void loadMonitor('background');
      },
    });

    return () => {
      detach();
    };
  }, [showId, isRealtimeEligible, loadMonitor]);

  // Bounded 30s polling fallback ONLY when eligible and disconnected/reconnecting.
  useEffect(() => {
    if (!showId || !shouldPollShowtimeMonitor(isRealtimeEligible, realtimeStatus)) {
      return;
    }

    const timer = window.setInterval(() => {
      if (isFetchingRef.current) return;
      void loadMonitor('background');
    }, MONITOR_FALLBACK_POLL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [showId, isRealtimeEligible, realtimeStatus, loadMonitor]);

  // Refresh when the browser tab returns to focus (catches missed broadcasts & expired holds).
  useEffect(() => {
    if (!showId) return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void loadMonitor('background');
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [showId, loadMonitor]);

  const svgBounds = useMemo(
    () => computeSvgBounds(monitor?.seats ?? []),
    [monitor?.seats],
  );

  const sectionLabels = useMemo(() => {
    const map = new Map<string, number>();
    for (const seat of monitor?.seats ?? []) {
      const existing = map.get(seat.section);
      if (existing === undefined || seat.y < existing) {
        map.set(seat.section, seat.y);
      }
    }
    return Array.from(map.entries());
  }, [monitor?.seats]);

  const statusPill = useMemo(() => {
    if (!isRealtimeEligible) {
      return {
        label: 'Manual',
        dotClass: 'bg-[var(--sc-ink-muted)]',
        title: 'Realtime updates are only active for published upcoming showtimes.',
      };
    }
    switch (realtimeStatus) {
      case 'connected':
        return {
          label: 'Live',
          dotClass: 'bg-[var(--sc-accent)]',
          title: 'Connected to live showtime updates.',
        };
      case 'connecting':
        return {
          label: 'Connecting…',
          dotClass: 'bg-[#9c8a66] animate-pulse',
          title: 'Establishing live connection.',
        };
      case 'reconnecting':
        return {
          label: 'Reconnecting…',
          dotClass: 'bg-[#9c8a66] animate-pulse',
          title: 'Live connection interrupted; retrying with 30s fallback polling.',
        };
    }
  }, [isRealtimeEligible, realtimeStatus]);

  return (
    <OrganizerLayout
      eyebrow="Showtime Monitor"
      title={loadedMonitorMatchesRoute ? monitor.showtime.event.title : 'Showtime Monitor'}
      subtitle={
        loadedMonitorMatchesRoute
          ? `${monitor.showtime.event.venueName}, ${monitor.showtime.event.venueCity} • ${formatEventDate(monitor.showtime.startsAt)} at ${formatShowTime(monitor.showtime.startsAt)}`
          : 'Live seat inventory and booking ledger.'
      }
      actions={
        <>
          {loadedMonitorMatchesRoute && (
            <div
              title={statusPill.title}
              aria-live="polite"
              className="inline-flex items-center gap-2 px-2.5 py-1.5 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] text-[11px] font-mono uppercase tracking-wider text-[var(--sc-ink-primary)]"
            >
              <span className={`w-2 h-2 rounded-full ${statusPill.dotClass}`} aria-hidden="true" />
              <span>{statusPill.label}</span>
            </div>
          )}

          <Button
            variant="secondary"
            size="sm"
            disabled={loading || isRefreshing}
            onClick={() => void loadMonitor(loadedMonitorMatchesRoute ? 'background' : 'initial')}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>{isRefreshing ? 'Syncing…' : 'Refresh'}</span>
          </Button>

          {loadedMonitorMatchesRoute && (
            <Link to={`/organizer/events/${monitor.showtime.event.id}`}>
              <Button variant="secondary" size="sm">
                <ArrowLeft className="w-3.5 h-3.5" /> Event
              </Button>
            </Link>
          )}
        </>
      }
    >
      {loading && !loadedMonitorMatchesRoute ? (
        <div className="space-y-6" aria-label="Loading showtime monitor">
          <div className="h-28 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse" />
          <div className="h-72 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse" />
        </div>
      ) : errorMessage && !loadedMonitorMatchesRoute ? (
        <div
          role="alert"
          className="border border-[var(--sc-accent)] bg-[var(--sc-bg-paper)] p-10 text-center max-w-xl mx-auto space-y-4"
        >
          <AlertCircle className="w-7 h-7 text-[var(--sc-accent)] mx-auto" />
          <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
            Could not load monitor
          </p>
          <p className="text-sm text-[var(--sc-ink-secondary)]">
            {errorMessage}
          </p>
          <Button variant="secondary" onClick={() => void loadMonitor('initial')}>
            <RefreshCw className="w-4 h-4" /> Retry
          </Button>
        </div>
      ) : !loadedMonitorMatchesRoute || !monitor ? (
        <div className="h-64 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse" />
      ) : (
        <div className="space-y-8">
          {/* Sync Meta & Non-blocking Refresh Error */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] font-mono text-[var(--sc-ink-muted)]">
            <span>
              {lastSyncedAt
                ? `Last synced at ${formatSyncTime(lastSyncedAt)}`
                : 'Awaiting initial sync'}
              {isRefreshing ? ' • Updating…' : ''}
            </span>
            {!isRealtimeEligible && (
              <span>Auto-updates disabled for non-public or past showtimes.</span>
            )}
          </div>

          {refreshError && (
            <div
              role="alert"
              className="border border-[var(--sc-accent)]/60 bg-[var(--sc-accent-soft)] px-4 py-2.5 text-xs text-[var(--sc-ink-primary)] flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 text-[var(--sc-accent)] shrink-0" />
              <span>Background refresh failed: {refreshError}. Showing last synced data.</span>
            </div>
          )}

          {/* KPI Strip */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] divide-y lg:divide-y-0 lg:divide-x divide-[var(--sc-border-hairline)]">
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Total Seats
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">
                {monitor.summary.totalSeats}
              </p>
            </div>
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Available
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">
                {monitor.summary.availableSeats}
              </p>
            </div>
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Active Holds
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">
                {monitor.summary.heldSeats}
              </p>
            </div>
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Booked
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">
                {monitor.summary.bookedSeats}
              </p>
            </div>
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Fill Rate
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">
                {formatPercent(monitor.summary.fillRatePercent)}
              </p>
            </div>
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Revenue
              </p>
              <p className="font-mono text-xl font-semibold tabular-nums">
                {formatINR(monitor.summary.confirmedRevenueMinor)}
              </p>
              <p className="text-[10px] font-mono text-[var(--sc-ink-muted)] tabular-nums">
                {monitor.summary.confirmedBookings} confirmed
              </p>
            </div>
          </div>

          {/* Seat Inventory Blueprint */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-editorial text-2xl sm:text-3xl text-[var(--sc-ink-primary)]">
                Seat Inventory
              </h2>
              <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-[var(--sc-ink-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 border border-[#141413] bg-white inline-block" />
                  Available
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 border border-[#9c8a66] bg-[#e8dfca] inline-block" />
                  Held
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 border border-[#8a857c] bg-[#c7c2b8] inline-block" />
                  Booked
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 border-2 border-[#1d4ed8] bg-white inline-block" />
                  Accessible
                </span>
              </div>
            </div>

            <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] overflow-x-auto p-2.5 sm:p-4">
              {svgBounds.width > 760 && (
                <p className="sm:hidden text-[10px] font-mono text-[var(--sc-ink-muted)] mb-2 flex items-center justify-between">
                  <span>Scroll horizontally to view full floorplan</span>
                  <span aria-hidden="true">↔</span>
                </p>
              )}
              <svg
                viewBox={`0 0 ${svgBounds.width} ${svgBounds.height}`}
                className={`w-full h-auto block ${svgBounds.width > 760 ? 'min-w-[560px]' : ''}`}
                role="img"
                aria-label="Read-only showtime seat inventory map"
              >
                <rect
                  x={svgBounds.width * 0.2}
                  y={24}
                  width={svgBounds.width * 0.6}
                  height={28}
                  fill="#141413"
                  rx={2}
                />
                <text
                  x={svgBounds.width / 2}
                  y={42}
                  textAnchor="middle"
                  fill="#faf8f5"
                  fontSize="11"
                  fontFamily="JetBrains Mono, monospace"
                  letterSpacing="0.2em"
                >
                  STAGE
                </text>
                {sectionLabels.map(([sectionName, minY]) => (
                  <text
                    key={sectionName}
                    x={24}
                    y={minY - 22}
                    fill="#5c5953"
                    fontSize="10"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {sectionName.toUpperCase()}
                  </text>
                ))}
                {monitor.seats.map((seat) => (
                  <g key={seat.showSeatId}>
                    <title>
                      {seat.section} • Row {seat.rowLabel} Seat {seat.seatNumber} — {seat.status} ({formatINR(seat.priceMinor)})
                    </title>
                    <rect
                      x={seat.x - 13}
                      y={seat.y - 13}
                      width={26}
                      height={26}
                      rx={3}
                      fill={seatFill(seat)}
                      stroke={seatStroke(seat)}
                      strokeWidth={seat.isAccessible ? 2 : 1.25}
                    />
                    <text
                      x={seat.x}
                      y={seat.y + 3.5}
                      textAnchor="middle"
                      fill="#141413"
                      fontSize="9"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {seat.status === 'BOOKED' ? '×' : `${seat.rowLabel}${seat.seatNumber}`}
                    </text>
                  </g>
                ))}
              </svg>
            </div>
          </section>

          {/* Recent Booking Ledger (No Customer PII) */}
          <section className="space-y-3">
            <h2 className="font-editorial text-2xl sm:text-3xl text-[var(--sc-ink-primary)]">
              Recent Booking Ledger
            </h2>
            {monitor.recentBookings.length === 0 ? (
              <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-8 text-center text-sm text-[var(--sc-ink-secondary)]">
                No booking activity recorded for this showtime yet.
              </div>
            ) : (
              <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="border-b border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                    <tr>
                      <th className="px-5 py-3 font-medium">Booking Ref</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                      <th className="px-5 py-3 font-medium">Payment</th>
                      <th className="px-5 py-3 font-medium text-right">Seats</th>
                      <th className="px-5 py-3 font-medium text-right">Amount</th>
                      <th className="px-5 py-3 font-medium text-right">Created</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--sc-border-hairline)]">
                    {monitor.recentBookings.map((b) => (
                      <tr key={b.id} className="hover:bg-[var(--sc-bg-canvas)]/50">
                        <td className="px-5 py-3 font-mono text-xs text-[var(--sc-ink-secondary)] break-all">
                          {b.id}
                        </td>
                        <td className="px-5 py-3">
                          <Badge tone={b.status === 'CONFIRMED' ? 'accent' : 'subtle'}>
                            {b.status}
                          </Badge>
                        </td>
                        <td className="px-5 py-3 font-mono text-xs text-[var(--sc-ink-secondary)]">
                          {b.latestPaymentStatus ?? '—'}
                        </td>
                        <td className="px-5 py-3 text-right font-mono tabular-nums">
                          {b.itemCount}
                        </td>
                        <td className="px-5 py-3 text-right font-mono tabular-nums">
                          {formatINR(b.totalMinor)}
                        </td>
                        <td className="px-5 py-3 text-right font-mono text-xs text-[var(--sc-ink-secondary)] whitespace-nowrap">
                          {formatEventDate(b.createdAt)} • {formatShowTime(b.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </OrganizerLayout>
  );
}
