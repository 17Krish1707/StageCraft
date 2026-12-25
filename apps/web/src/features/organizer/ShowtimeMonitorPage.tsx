import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import { formatEventDate, formatINR, formatShowTime } from '../../lib/format';
import type { ShowtimeMonitorResponseDto, ShowtimeMonitorSeatDto } from '../../types/organizer';
import { fetchShowtimeMonitorApi } from './organizerApi';
import { OrganizerLayout } from './OrganizerLayout';
import { computeSvgBounds, formatPercent } from './organizerUtils';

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

export function ShowtimeMonitorPage() {
  const { showId } = useParams<{ showId: string }>();

  const [monitor, setMonitor] = useState<ShowtimeMonitorResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!showId) {
      setErrorMessage('Invalid showtime ID.');
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setErrorMessage(null);

    fetchShowtimeMonitorApi(showId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setMonitor(res);
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setErrorMessage(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load showtime monitor data.',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [showId, reloadKey]);

  const svgBounds = useMemo(
    () => computeSvgBounds(monitor?.seats ?? []),
    [monitor?.seats],
  );

  return (
    <OrganizerLayout
      eyebrow="Showtime Monitor"
      title={monitor?.showtime.event.title ?? 'Showtime Monitor'}
      subtitle={
        monitor
          ? `${monitor.showtime.event.venueName}, ${monitor.showtime.event.venueCity} • ${formatEventDate(monitor.showtime.startsAt)} at ${formatShowTime(monitor.showtime.startsAt)}`
          : 'Live seat inventory and booking ledger (manual refresh; realtime arrives in M6.3).'
      }
      actions={
        <>
          <Button
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => setReloadKey((k) => k + 1)}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
          </Button>
          {monitor && (
            <Link to={`/organizer/events/${monitor.showtime.event.id}`}>
              <Button variant="secondary" size="sm">
                <ArrowLeft className="w-3.5 h-3.5" /> Event
              </Button>
            </Link>
          )}
        </>
      }
    >
      {loading && !monitor ? (
        <div className="space-y-6" aria-label="Loading showtime monitor">
          <div className="h-28 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse" />
          <div className="h-72 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse" />
        </div>
      ) : errorMessage || !monitor ? (
        <div
          role="alert"
          className="border border-[var(--sc-accent)] bg-[var(--sc-bg-paper)] p-10 text-center max-w-xl mx-auto space-y-4"
        >
          <AlertCircle className="w-7 h-7 text-[var(--sc-accent)] mx-auto" />
          <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
            Could not load monitor
          </p>
          <p className="text-sm text-[var(--sc-ink-secondary)]">
            {errorMessage ?? 'Showtime not found.'}
          </p>
          <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
            <RefreshCw className="w-4 h-4" /> Retry
          </Button>
        </div>
      ) : (
        <div className="space-y-8">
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
              </div>
            </div>

            <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] overflow-x-auto p-4">
              <svg
                viewBox={`0 0 ${svgBounds.width} ${svgBounds.height}`}
                className="w-full min-w-[540px] h-auto block"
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
