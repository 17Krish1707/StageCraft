import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, CalendarDays, Plus, RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import { formatEventDate } from '../../lib/format';
import type {
  OrganizerEventListItemDto,
  OrganizerEventStatus,
  OrganizerVenueListItemDto,
} from '../../types/organizer';
import {
  createOrganizerEventApi,
  fetchOrganizerEventsApi,
  fetchOrganizerVenuesApi,
} from './organizerApi';
import { OrganizerLayout } from './OrganizerLayout';
import { validateCreateEventForm } from './organizerUtils';

type StatusFilter = 'ALL' | OrganizerEventStatus;

const STATUS_FILTERS: StatusFilter[] = ['ALL', 'DRAFT', 'PUBLISHED', 'ARCHIVED'];

function badgeTone(status: OrganizerEventStatus) {
  switch (status) {
    case 'PUBLISHED':
      return 'accent' as const;
    case 'DRAFT':
      return 'outline' as const;
    case 'ARCHIVED':
      return 'subtle' as const;
  }
}

export function OrganizerEventsPage() {
  const [events, setEvents] = useState<OrganizerEventListItemDto[]>([]);
  const [venues, setVenues] = useState<OrganizerVenueListItemDto[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [venueId, setVenueId] = useState('');
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setErrorMessage(null);

    Promise.all([
      fetchOrganizerEventsApi(statusFilter === 'ALL' ? undefined : statusFilter, controller.signal),
      fetchOrganizerVenuesApi(controller.signal),
    ])
      .then(([eventsRes, venuesRes]) => {
        if (controller.signal.aborted) return;
        setEvents(eventsRes.events);
        setVenues(venuesRes.venues);
        setVenueId((prev) => prev || venuesRes.venues[0]?.id || '');
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setErrorMessage(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load events right now.',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [statusFilter, reloadKey]);

  const handleCreateEvent = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;

    setFormError(null);
    setSuccessMessage(null);

    const validationError = validateCreateEventForm({
      venueId,
      title,
      slug,
      category,
      description,
    });
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setSubmitting(true);
    try {
      const normalizedSlug = slug.trim().toLowerCase();
      const res = await createOrganizerEventApi({
        venueId,
        title: title.trim(),
        ...(normalizedSlug ? { slug: normalizedSlug } : {}),
        category: category.trim(),
        description: description.trim(),
      });
      setTitle('');
      setSlug('');
      setCategory('');
      setDescription('');
      setShowCreateForm(false);
      setSuccessMessage(`Draft event "${res.event.title}" created. Open it to add showtimes and publish.`);
      setReloadKey((k) => k + 1);
    } catch (err: unknown) {
      setFormError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to create event right now.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <OrganizerLayout
      title="Events"
      subtitle="Create draft productions, attach showtimes with section pricing, and publish to the Programme."
      actions={
        <Button
          variant={showCreateForm ? 'secondary' : 'primary'}
          size="sm"
          onClick={() => {
            setFormError(null);
            setShowCreateForm((v) => !v);
          }}
        >
          <Plus className="w-4 h-4" />
          <span>{showCreateForm ? 'Close Form' : 'New Event'}</span>
        </Button>
      }
    >
      <div className="space-y-6">
        {successMessage && (
          <div
            role="status"
            className="border border-[var(--sc-border-strong)] bg-[var(--sc-bg-subtle)] px-4 py-3 text-sm text-[var(--sc-ink-primary)]"
          >
            {successMessage}
          </div>
        )}

        {showCreateForm && (
          <form
            onSubmit={(e) => void handleCreateEvent(e)}
            noValidate
            className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-5"
          >
            <div className="border-b border-[var(--sc-border-hairline)] pb-3">
              <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
                Create Draft Event
              </h2>
              <p className="text-xs text-[var(--sc-ink-secondary)] mt-1">
                New events start as DRAFT until at least one showtime with full seat inventory is added.
              </p>
            </div>

            {venues.length === 0 ? (
              <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] p-4 text-sm text-[var(--sc-ink-secondary)] flex flex-wrap items-center justify-between gap-3">
                <span>You need at least one venue before creating an event.</span>
                <Link to="/organizer/venues">
                  <Button variant="secondary" size="sm">Create Venue</Button>
                </Link>
              </div>
            ) : (
              <>
                {formError && (
                  <div
                    role="alert"
                    className="border border-[var(--sc-accent)] bg-[var(--sc-accent-soft)] px-3.5 py-2.5 text-sm text-[var(--sc-ink-primary)] flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="event-title"
                      className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                    >
                      Event Title
                    </label>
                    <input
                      id="event-title"
                      type="text"
                      required
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      disabled={submitting}
                      placeholder="Midnight Ragas at the Hall"
                      className="w-full px-3.5 py-2 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)]"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="event-venue"
                      className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                    >
                      Venue
                    </label>
                    <select
                      id="event-venue"
                      value={venueId}
                      onChange={(e) => setVenueId(e.target.value)}
                      disabled={submitting}
                      className="w-full px-3.5 py-2 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)]"
                    >
                      {venues.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name} — {v.city} ({v.seatCount} seats)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="event-category"
                      className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                    >
                      Category
                    </label>
                    <input
                      id="event-category"
                      type="text"
                      required
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      disabled={submitting}
                      placeholder="Classical & Jazz"
                      className="w-full px-3.5 py-2 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)]"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="event-slug"
                      className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                    >
                      Slug (optional)
                    </label>
                    <input
                      id="event-slug"
                      type="text"
                      value={slug}
                      onChange={(e) => setSlug(e.target.value)}
                      disabled={submitting}
                      placeholder="midnight-ragas"
                      className="w-full px-3.5 py-2 text-sm font-mono bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="event-description"
                    className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                  >
                    Description
                  </label>
                  <textarea
                    id="event-description"
                    rows={3}
                    required
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    disabled={submitting}
                    placeholder="Editorial description of the performance, artists, and programme."
                    className="w-full px-3.5 py-2 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)]"
                  />
                </div>

                <div className="flex items-center gap-3">
                  <Button type="submit" variant="primary" disabled={submitting}>
                    {submitting ? 'Creating…' : 'Create Draft Event'}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={submitting}
                    onClick={() => setShowCreateForm(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </>
            )}
          </form>
        )}

        {/* Status Filter Tabs */}
        <div
          role="tablist"
          aria-label="Filter events by status"
          className="flex items-center gap-2 overflow-x-auto pb-1"
        >
          {STATUS_FILTERS.map((filter) => {
            const active = statusFilter === filter;
            return (
              <button
                key={filter}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(filter)}
                className={`px-3.5 py-1.5 text-xs font-mono uppercase tracking-wider border cursor-pointer transition-colors ${
                  active
                    ? 'bg-[var(--sc-bg-ink)] text-[var(--sc-ink-inverse)] border-[var(--sc-bg-ink)]'
                    : 'bg-transparent text-[var(--sc-ink-secondary)] border-[var(--sc-border-hairline)] hover:border-[var(--sc-border-strong)]'
                }`}
              >
                {filter}
              </button>
            );
          })}
        </div>

        {loading ? (
          <div className="space-y-3" aria-label="Loading events">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-20 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse"
              />
            ))}
          </div>
        ) : errorMessage ? (
          <div
            role="alert"
            className="border border-[var(--sc-accent)] bg-[var(--sc-bg-paper)] p-10 text-center max-w-xl mx-auto space-y-4"
          >
            <AlertCircle className="w-7 h-7 text-[var(--sc-accent)] mx-auto" />
            <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
              Could not load events
            </p>
            <p className="text-sm text-[var(--sc-ink-secondary)]">{errorMessage}</p>
            <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
              <RefreshCw className="w-4 h-4" /> Retry
            </Button>
          </div>
        ) : events.length === 0 ? (
          <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-12 text-center max-w-xl mx-auto space-y-3">
            <CalendarDays className="w-8 h-8 text-[var(--sc-ink-muted)] mx-auto" strokeWidth={1.5} />
            <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
              {statusFilter === 'ALL' ? 'No events yet' : `No ${statusFilter.toLowerCase()} events`}
            </h2>
            <p className="text-sm text-[var(--sc-ink-secondary)]">
              {statusFilter === 'ALL'
                ? 'Create a draft event to configure showtimes and publish.'
                : 'Switch status filters or create a new event.'}
            </p>
          </div>
        ) : (
          <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="border-b border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                <tr>
                  <th className="px-5 py-3 font-medium">Event</th>
                  <th className="px-5 py-3 font-medium">Venue</th>
                  <th className="px-5 py-3 font-medium">Category</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium text-right">Showtimes</th>
                  <th className="px-5 py-3 font-medium text-right">Created</th>
                  <th className="px-5 py-3 font-medium text-right">Manage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--sc-border-hairline)]">
                {events.map((event) => (
                  <tr key={event.id} className="hover:bg-[var(--sc-bg-canvas)]/50">
                    <td className="px-5 py-4">
                      <p className="font-medium text-[var(--sc-ink-primary)]">{event.title}</p>
                      <p className="text-xs font-mono text-[var(--sc-ink-muted)]">{event.slug}</p>
                    </td>
                    <td className="px-5 py-4 text-[var(--sc-ink-secondary)]">
                      {event.venue.name}, {event.venue.city}
                    </td>
                    <td className="px-5 py-4 text-[var(--sc-ink-secondary)]">{event.category}</td>
                    <td className="px-5 py-4">
                      <Badge tone={badgeTone(event.status)}>{event.status}</Badge>
                    </td>
                    <td className="px-5 py-4 text-right font-mono tabular-nums">
                      {event.showtimeCount}
                    </td>
                    <td className="px-5 py-4 text-right font-mono text-xs text-[var(--sc-ink-secondary)] whitespace-nowrap">
                      {formatEventDate(event.createdAt)}
                    </td>
                    <td className="px-5 py-4 text-right">
                      <Link to={`/organizer/events/${event.id}`}>
                        <Button variant="secondary" size="sm">
                          <span>Showtimes</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </Button>
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </OrganizerLayout>
  );
}
