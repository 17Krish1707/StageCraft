import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import { formatEventDate, formatINR } from '../../lib/format';
import type {
  OrganizerAnalyticsResponseDto,
  OrganizerEventListItemDto,
  OrganizerVenueListItemDto,
} from '../../types/organizer';
import {
  fetchOrganizerAnalyticsApi,
  fetchOrganizerEventsApi,
  fetchOrganizerVenuesApi,
} from './organizerApi';
import { OrganizerLayout } from './OrganizerLayout';

function statusBadgeTone(status: OrganizerEventListItemDto['status']) {
  switch (status) {
    case 'PUBLISHED':
      return 'accent' as const;
    case 'DRAFT':
      return 'outline' as const;
    case 'ARCHIVED':
      return 'subtle' as const;
  }
}

export function OrganizerOverviewPage() {
  const [venues, setVenues] = useState<OrganizerVenueListItemDto[]>([]);
  const [events, setEvents] = useState<OrganizerEventListItemDto[]>([]);
  const [analytics, setAnalytics] = useState<OrganizerAnalyticsResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setErrorMessage(null);

    Promise.all([
      fetchOrganizerVenuesApi(controller.signal),
      fetchOrganizerEventsApi(undefined, controller.signal),
      fetchOrganizerAnalyticsApi(undefined, controller.signal),
    ])
      .then(([venuesRes, eventsRes, analyticsRes]) => {
        if (controller.signal.aborted) return;
        setVenues(venuesRes.venues);
        setEvents(eventsRes.events);
        setAnalytics(analyticsRes);
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setErrorMessage(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load organizer overview right now.',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [reloadKey]);

  const publishedCount = events.filter((e) => e.status === 'PUBLISHED').length;
  const draftCount = events.filter((e) => e.status === 'DRAFT').length;
  const recentEvents = events.slice(0, 6);

  return (
    <OrganizerLayout
      title="Overview"
      subtitle="Live operational summary of your venues, productions, and confirmed bookings."
      actions={
        <>
          <Link to="/organizer/venues">
            <Button variant="secondary" size="sm">Manage Venues</Button>
          </Link>
          <Link to="/organizer/events">
            <Button variant="primary" size="sm">Manage Events</Button>
          </Link>
        </>
      }
    >
      {loading ? (
        <div className="space-y-8" aria-label="Loading overview">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-28 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse"
              />
            ))}
          </div>
          <div className="h-64 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse" />
        </div>
      ) : errorMessage ? (
        <div
          role="alert"
          className="border border-[var(--sc-accent)] bg-[var(--sc-bg-paper)] p-10 text-center max-w-xl mx-auto space-y-4"
        >
          <AlertCircle className="w-7 h-7 text-[var(--sc-accent)] mx-auto" />
          <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
            Could not load overview
          </p>
          <p className="text-sm text-[var(--sc-ink-secondary)]">{errorMessage}</p>
          <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
            <RefreshCw className="w-4 h-4" /> Retry
          </Button>
        </div>
      ) : (
        <div className="space-y-10">
          {/* KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-5 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] divide-y lg:divide-y-0 lg:divide-x divide-[var(--sc-border-hairline)]">
            <div className="p-5 sm:p-6 space-y-1.5">
              <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                Venues
              </p>
              <p className="font-mono text-3xl font-semibold text-[var(--sc-ink-primary)] tabular-nums">
                {venues.length}
              </p>
            </div>
            <div className="p-5 sm:p-6 space-y-1.5">
              <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                Total Events
              </p>
              <p className="font-mono text-3xl font-semibold text-[var(--sc-ink-primary)] tabular-nums">
                {events.length}
              </p>
            </div>
            <div className="p-5 sm:p-6 space-y-1.5">
              <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                Published
              </p>
              <p className="font-mono text-3xl font-semibold text-[var(--sc-ink-primary)] tabular-nums">
                {publishedCount}
              </p>
            </div>
            <div className="p-5 sm:p-6 space-y-1.5">
              <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                Drafts
              </p>
              <p className="font-mono text-3xl font-semibold text-[var(--sc-ink-primary)] tabular-nums">
                {draftCount}
              </p>
            </div>
            <div className="p-5 sm:p-6 space-y-1.5 col-span-2 lg:col-span-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                Confirmed Revenue
              </p>
              <p className="font-mono text-2xl sm:text-3xl font-semibold text-[var(--sc-ink-primary)] tabular-nums">
                {formatINR(analytics?.totals.confirmedRevenueMinor ?? 0)}
              </p>
              <p className="text-[11px] font-mono text-[var(--sc-ink-muted)] tabular-nums">
                {analytics?.totals.confirmedBookings ?? 0}{' '}
                {(analytics?.totals.confirmedBookings ?? 0) === 1
                  ? 'confirmed booking'
                  : 'confirmed bookings'}
              </p>
            </div>
          </div>

          {/* Recent Events */}
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-editorial text-2xl sm:text-3xl text-[var(--sc-ink-primary)]">
                Recent Events
              </h2>
              <Link
                to="/organizer/events"
                className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)]"
              >
                <span>View all</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            {recentEvents.length === 0 ? (
              <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-10 text-center space-y-3">
                <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
                  No events yet
                </p>
                <p className="text-sm text-[var(--sc-ink-secondary)]">
                  Start by creating a venue with a seat layout, then publish your first production.
                </p>
                <div className="flex justify-center gap-3 pt-2">
                  <Link to="/organizer/venues">
                    <Button variant="secondary" size="sm">Create Venue</Button>
                  </Link>
                  <Link to="/organizer/events">
                    <Button variant="primary" size="sm">Create Event</Button>
                  </Link>
                </div>
              </div>
            ) : (
              <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="border-b border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                    <tr>
                      <th className="px-5 py-3 font-medium">Event</th>
                      <th className="px-5 py-3 font-medium">Venue</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                      <th className="px-5 py-3 font-medium text-right">Showtimes</th>
                      <th className="px-5 py-3 font-medium text-right">Created</th>
                      <th className="px-5 py-3 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--sc-border-hairline)]">
                    {recentEvents.map((event) => (
                      <tr key={event.id} className="hover:bg-[var(--sc-bg-canvas)]/50">
                        <td className="px-5 py-3.5">
                          <p className="font-medium text-[var(--sc-ink-primary)]">{event.title}</p>
                          <p className="text-xs text-[var(--sc-ink-muted)]">{event.category}</p>
                        </td>
                        <td className="px-5 py-3.5 text-[var(--sc-ink-secondary)]">
                          {event.venue.name}, {event.venue.city}
                        </td>
                        <td className="px-5 py-3.5">
                          <Badge tone={statusBadgeTone(event.status)}>{event.status}</Badge>
                        </td>
                        <td className="px-5 py-3.5 text-right font-mono tabular-nums">
                          {event.showtimeCount}
                        </td>
                        <td className="px-5 py-3.5 text-right font-mono text-xs text-[var(--sc-ink-secondary)] whitespace-nowrap">
                          {formatEventDate(event.createdAt)}
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          <Link to={`/organizer/events/${event.id}`}>
                            <Button variant="secondary" size="sm">Manage</Button>
                          </Link>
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
