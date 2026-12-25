import { useEffect, useState } from 'react';
import { AlertCircle, BarChart3, RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import { formatINR } from '../../lib/format';
import type {
  OrganizerAnalyticsResponseDto,
  OrganizerEventListItemDto,
} from '../../types/organizer';
import { fetchOrganizerAnalyticsApi, fetchOrganizerEventsApi } from './organizerApi';
import { OrganizerLayout } from './OrganizerLayout';
import { formatPercent } from './organizerUtils';

export function OrganizerAnalyticsPage() {
  const [events, setEvents] = useState<OrganizerEventListItemDto[]>([]);
  const [eventsLoadError, setEventsLoadError] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [analytics, setAnalytics] = useState<OrganizerAnalyticsResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setEventsLoadError(null);
    fetchOrganizerEventsApi(undefined, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setEvents(res.events);
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setEventsLoadError(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load events list for filtering.',
        );
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setErrorMessage(null);

    fetchOrganizerAnalyticsApi(selectedEventId || undefined, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setAnalytics(res);
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setErrorMessage(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load analytics right now.',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [selectedEventId, reloadKey]);

  const maxDailyRevenue = analytics
    ? Math.max(1, ...analytics.dailySeries.map((p) => p.confirmedRevenueMinor))
    : 1;

  return (
    <OrganizerLayout
      title="Analytics"
      subtitle="PostgreSQL-derived conversion rates, payment outcomes, and confirmed INR revenue."
      actions={
        <div className="flex items-center gap-2.5">
          <label htmlFor="analytics-event-filter" className="sr-only">
            Filter by event
          </label>
          <select
            id="analytics-event-filter"
            value={selectedEventId}
            onChange={(e) => setSelectedEventId(e.target.value)}
            className="px-3 py-2 text-xs font-mono bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)] text-[var(--sc-ink-primary)]"
          >
            <option value="">All Events</option>
            {events.map((evt) => (
              <option key={evt.id} value={evt.id}>
                {evt.title}
              </option>
            ))}
          </select>
          <Button
            variant="secondary"
            size="sm"
            disabled={loading}
            onClick={() => setReloadKey((k) => k + 1)}
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </Button>
        </div>
      }
    >
      {loading && !analytics ? (
        <div className="space-y-6" aria-label="Loading analytics">
          <div className="h-28 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse" />
          <div className="h-64 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse" />
        </div>
      ) : errorMessage || !analytics ? (
        <div
          role="alert"
          className="border border-[var(--sc-accent)] bg-[var(--sc-bg-paper)] p-10 text-center max-w-xl mx-auto space-y-4"
        >
          <AlertCircle className="w-7 h-7 text-[var(--sc-accent)] mx-auto" />
          <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
            Could not load analytics
          </p>
          <p className="text-sm text-[var(--sc-ink-secondary)]">
            {errorMessage ?? 'No analytics available.'}
          </p>
          <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
            <RefreshCw className="w-4 h-4" /> Retry
          </Button>
        </div>
      ) : (
        <div className="space-y-8">
          {eventsLoadError && (
            <div
              role="alert"
              className="border border-[var(--sc-border-strong)] bg-[var(--sc-bg-subtle)] px-4 py-2.5 text-xs font-mono text-[var(--sc-ink-secondary)]"
            >
              Event filter unavailable: {eventsLoadError}
            </div>
          )}

          {/* KPI Strip */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] divide-y lg:divide-y-0 lg:divide-x divide-[var(--sc-border-hairline)]">
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Total Bookings
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">
                {analytics.totals.totalBookings}
              </p>
            </div>
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Confirmed
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">
                {analytics.totals.confirmedBookings}
              </p>
            </div>
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Pending Holds
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">
                {analytics.totals.pendingHoldBookings}
              </p>
            </div>
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Expired
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">
                {analytics.totals.expiredBookings}
              </p>
            </div>
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Cancelled
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">
                {analytics.totals.cancelledBookings}
              </p>
            </div>
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                Revenue (INR)
              </p>
              <p className="font-mono text-xl font-semibold tabular-nums">
                {formatINR(analytics.totals.confirmedRevenueMinor)}
              </p>
            </div>
          </div>

          {/* Conversion Funnel & Payment Transactions */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-5">
              <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
                Booking Conversion
              </h2>
              {analytics.totals.totalBookings === 0 ? (
                <p className="text-sm text-[var(--sc-ink-secondary)]">
                  No bookings recorded yet for this selection.
                </p>
              ) : (
                <div className="space-y-4">
                  {[
                    {
                      label: 'Confirmed',
                      percent: analytics.conversion.confirmedRatePercent,
                      color: 'bg-[var(--sc-accent)]',
                    },
                    {
                      label: 'Expired',
                      percent: analytics.conversion.expiredRatePercent,
                      color: 'bg-[#9c8a66]',
                    },
                    {
                      label: 'Cancelled',
                      percent: analytics.conversion.cancelledRatePercent,
                      color: 'bg-[#c7c2b8]',
                    },
                  ].map((row) => (
                    <div key={row.label} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-mono">
                        <span className="text-[var(--sc-ink-secondary)]">{row.label}</span>
                        <span className="font-semibold tabular-nums">{formatPercent(row.percent)}</span>
                      </div>
                      <div className="h-2.5 w-full bg-[var(--sc-bg-subtle)] overflow-hidden">
                        <div
                          className={`h-full ${row.color}`}
                          style={{ width: `${Math.min(100, Math.max(0, row.percent))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-5">
              <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
                Payment Transactions
              </h2>
              <div className="grid grid-cols-3 gap-4 pt-1">
                <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] p-4 space-y-1">
                  <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                    Captured
                  </p>
                  <p className="font-mono text-2xl font-semibold tabular-nums">
                    {analytics.paymentTransactions.capturedCount}
                  </p>
                </div>
                <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] p-4 space-y-1">
                  <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                    Authorized
                  </p>
                  <p className="font-mono text-2xl font-semibold tabular-nums">
                    {analytics.paymentTransactions.authorizedCount}
                  </p>
                </div>
                <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] p-4 space-y-1">
                  <p className="text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                    Failed
                  </p>
                  <p className="font-mono text-2xl font-semibold tabular-nums">
                    {analytics.paymentTransactions.failedCount}
                  </p>
                </div>
              </div>
            </section>
          </div>

          {/* Daily Confirmed Series */}
          <section className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-5">
            <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
              Daily Confirmed Revenue
            </h2>
            {analytics.dailySeries.length === 0 ? (
              <div className="py-6 text-center space-y-2">
                <BarChart3 className="w-7 h-7 text-[var(--sc-ink-muted)] mx-auto" strokeWidth={1.5} />
                <p className="text-sm text-[var(--sc-ink-secondary)]">
                  No confirmed revenue days recorded yet.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {analytics.dailySeries.map((point) => (
                  <div
                    key={point.date}
                    className="grid grid-cols-12 items-center gap-3 text-xs font-mono"
                  >
                    <span className="col-span-3 sm:col-span-2 text-[var(--sc-ink-secondary)]">
                      {point.date}
                    </span>
                    <div className="col-span-6 sm:col-span-7 h-3 bg-[var(--sc-bg-subtle)]">
                      <div
                        className="h-full bg-[var(--sc-bg-ink)]"
                        style={{
                          width: `${Math.min(100, Math.round((point.confirmedRevenueMinor / maxDailyRevenue) * 100))}%`,
                        }}
                      />
                    </div>
                    <span className="col-span-3 text-right tabular-nums text-[var(--sc-ink-primary)]">
                      {formatINR(point.confirmedRevenueMinor)} ({point.confirmedBookings})
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Event Performance Table */}
          <section className="space-y-3">
            <h2 className="font-editorial text-2xl sm:text-3xl text-[var(--sc-ink-primary)]">
              Event Performance
            </h2>
            {analytics.eventPerformance.length === 0 ? (
              <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-8 text-center text-sm text-[var(--sc-ink-secondary)]">
                No events found for this scope.
              </div>
            ) : (
              <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="border-b border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                    <tr>
                      <th className="px-5 py-3 font-medium">Event</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                      <th className="px-5 py-3 font-medium text-right">Showtimes</th>
                      <th className="px-5 py-3 font-medium text-right">Booked / Total</th>
                      <th className="px-5 py-3 font-medium text-right">Fill Rate</th>
                      <th className="px-5 py-3 font-medium text-right">Confirmed</th>
                      <th className="px-5 py-3 font-medium text-right">Revenue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--sc-border-hairline)]">
                    {analytics.eventPerformance.map((row) => (
                      <tr key={row.eventId} className="hover:bg-[var(--sc-bg-canvas)]/50">
                        <td className="px-5 py-3.5">
                          <p className="font-medium text-[var(--sc-ink-primary)]">{row.title}</p>
                          <p className="text-xs text-[var(--sc-ink-muted)]">
                            {row.venueName}, {row.venueCity}
                          </p>
                        </td>
                        <td className="px-5 py-3.5">
                          <Badge tone={row.status === 'PUBLISHED' ? 'accent' : 'subtle'}>
                            {row.status}
                          </Badge>
                        </td>
                        <td className="px-5 py-3.5 text-right font-mono tabular-nums">
                          {row.showtimeCount}
                        </td>
                        <td className="px-5 py-3.5 text-right font-mono tabular-nums">
                          {row.bookedSeats} / {row.totalSeats}
                        </td>
                        <td className="px-5 py-3.5 text-right font-mono tabular-nums">
                          {formatPercent(row.fillRatePercent)}
                        </td>
                        <td className="px-5 py-3.5 text-right font-mono tabular-nums">
                          {row.confirmedBookings}
                        </td>
                        <td className="px-5 py-3.5 text-right font-mono font-semibold tabular-nums">
                          {formatINR(row.confirmedRevenueMinor)}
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
