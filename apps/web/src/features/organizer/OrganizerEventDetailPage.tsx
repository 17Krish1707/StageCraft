import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, Plus, RefreshCw } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import { formatEventDate, formatShowTime } from '../../lib/format';
import type {
  OrganizerEventListItemDto,
  OrganizerShowtimeListItemDto,
  OrganizerVenueDetailDto,
} from '../../types/organizer';
import {
  createEventShowtimeApi,
  fetchEventShowtimesApi,
  fetchOrganizerEventsApi,
  fetchOrganizerVenueDetailApi,
  publishOrganizerEventApi,
} from './organizerApi';
import { OrganizerLayout } from './OrganizerLayout';
import { formatPercent, validateCreateShowtimeForm } from './organizerUtils';

export function OrganizerEventDetailPage() {
  const { eventId } = useParams<{ eventId: string }>();

  const [event, setEvent] = useState<OrganizerEventListItemDto | null>(null);
  const [venueDetail, setVenueDetail] = useState<OrganizerVenueDetailDto | null>(null);
  const [showtimes, setShowtimes] = useState<OrganizerShowtimeListItemDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [showPublishConfirm, setShowPublishConfirm] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const [showCreateShowtime, setShowCreateShowtime] = useState(false);
  const [startsAtLocal, setStartsAtLocal] = useState('');
  const [showtimeStatus, setShowtimeStatus] = useState<'ON_SALE' | 'SCHEDULED'>('ON_SALE');
  const [sectionPricesRupees, setSectionPricesRupees] = useState<Record<string, string>>({});
  const [submittingShowtime, setSubmittingShowtime] = useState(false);

  useEffect(() => {
    if (!eventId) {
      setErrorMessage('Invalid event ID.');
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setErrorMessage(null);

    Promise.all([
      fetchOrganizerEventsApi(undefined, controller.signal),
      fetchEventShowtimesApi(eventId, controller.signal),
    ])
      .then(async ([eventsRes, showtimesRes]) => {
        if (controller.signal.aborted) return;
        const found = eventsRes.events.find((e) => e.id === eventId) ?? null;
        if (!found) {
          setErrorMessage('Event not found.');
          return;
        }
        setEvent(found);
        setShowtimes(showtimesRes.showtimes);

        const venueRes = await fetchOrganizerVenueDetailApi(found.venueId, controller.signal);
        if (controller.signal.aborted) return;
        setVenueDetail(venueRes.venue);
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setErrorMessage(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load event details right now.',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [eventId, reloadKey]);

  const sections = useMemo(() => {
    if (!venueDetail) return [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const seat of venueDetail.seats) {
      if (!seen.has(seat.section)) {
        seen.add(seat.section);
        list.push(seat.section);
      }
    }
    return list;
  }, [venueDetail]);

  const handlePublish = async () => {
    if (!eventId || publishing) return;
    setPublishing(true);
    setActionError(null);
    setSuccessMessage(null);

    try {
      await publishOrganizerEventApi(eventId);
      setShowPublishConfirm(false);
      setSuccessMessage('Event published! It is now visible on the public Programme.');
      setReloadKey((k) => k + 1);
    } catch (err: unknown) {
      setActionError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to publish event right now.',
      );
    } finally {
      setPublishing(false);
    }
  };

  const handleCreateShowtime = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!eventId || submittingShowtime) return;

    setActionError(null);
    setSuccessMessage(null);

    const validationError = validateCreateShowtimeForm({
      startsAtLocal,
      sectionPricesRupees,
      sections,
    });
    if (validationError) {
      setActionError(validationError);
      return;
    }

    setSubmittingShowtime(true);
    try {
      const isoStartsAt = new Date(startsAtLocal).toISOString();
      const sectionPrices = sections.map((section) => ({
        section,
        priceMinor: Math.round(Number(sectionPricesRupees[section]) * 100),
      }));

      const res = await createEventShowtimeApi(eventId, {
        startsAt: isoStartsAt,
        status: showtimeStatus,
        sectionPrices,
      });
      setShowCreateShowtime(false);
      setStartsAtLocal('');
      setSuccessMessage(`Showtime created with ${res.showtime.seatCount} seats.`);
      setReloadKey((k) => k + 1);
    } catch (err: unknown) {
      setActionError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to create showtime right now.',
      );
    } finally {
      setSubmittingShowtime(false);
    }
  };

  return (
    <OrganizerLayout
      eyebrow="Event & Showtimes"
      title={event?.title ?? 'Event Management'}
      subtitle={event ? `${event.category} • ${event.venue.name}, ${event.venue.city}` : undefined}
      actions={
        <Link to="/organizer/events">
          <Button variant="secondary" size="sm">
            <ArrowLeft className="w-3.5 h-3.5" /> All Events
          </Button>
        </Link>
      }
    >
      {loading ? (
        <div className="h-64 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse" />
      ) : errorMessage || !event ? (
        <div
          role="alert"
          className="border border-[var(--sc-accent)] bg-[var(--sc-bg-paper)] p-10 text-center max-w-xl mx-auto space-y-4"
        >
          <AlertCircle className="w-7 h-7 text-[var(--sc-accent)] mx-auto" />
          <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
            Could not load event
          </p>
          <p className="text-sm text-[var(--sc-ink-secondary)]">
            {errorMessage ?? 'Event not found.'}
          </p>
          <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
            <RefreshCw className="w-4 h-4" /> Retry
          </Button>
        </div>
      ) : (
        <div className="space-y-8">
          {successMessage && (
            <div
              role="status"
              className="border border-[var(--sc-border-strong)] bg-[var(--sc-bg-subtle)] px-4 py-3 text-sm text-[var(--sc-ink-primary)] flex items-start gap-2"
            >
              <CheckCircle2 className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
              <span>{successMessage}</span>
            </div>
          )}

          {actionError && (
            <div
              role="alert"
              className="border border-[var(--sc-accent)] bg-[var(--sc-accent-soft)] px-4 py-3 text-sm text-[var(--sc-ink-primary)] flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
              <span>{actionError}</span>
            </div>
          )}

          {/* Event Summary & Publish */}
          <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Badge tone={event.status === 'PUBLISHED' ? 'accent' : 'outline'}>
                  {event.status}
                </Badge>
                <span className="text-xs font-mono text-[var(--sc-ink-muted)]">/{event.slug}</span>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                {event.status !== 'ARCHIVED' && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setActionError(null);
                      setShowCreateShowtime((v) => !v);
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{showCreateShowtime ? 'Close Showtime Form' : 'Add Showtime'}</span>
                  </Button>
                )}
                {event.status === 'DRAFT' && !showPublishConfirm && (
                  <Button
                    variant="accent"
                    size="sm"
                    onClick={() => {
                      setActionError(null);
                      setShowPublishConfirm(true);
                    }}
                  >
                    Publish Event
                  </Button>
                )}
              </div>
            </div>

            <p className="text-sm text-[var(--sc-ink-secondary)] leading-relaxed">
              {event.description}
            </p>

            {showPublishConfirm && (
              <div
                role="region"
                aria-label="Confirm publish event"
                className="border border-[var(--sc-accent)] bg-[var(--sc-bg-canvas)] p-4 flex flex-wrap items-center justify-between gap-4"
              >
                <p className="text-sm text-[var(--sc-ink-primary)]">
                  Publish <strong>{event.title}</strong> to the public Stagecraft Programme?
                </p>
                <div className="flex items-center gap-2.5">
                  <Button
                    variant="accent"
                    size="sm"
                    disabled={publishing}
                    onClick={() => void handlePublish()}
                  >
                    {publishing ? 'Publishing…' : 'Confirm Publish'}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={publishing}
                    onClick={() => setShowPublishConfirm(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* Create Showtime Form */}
          {showCreateShowtime && (
            <form
              onSubmit={(e) => void handleCreateShowtime(e)}
              noValidate
              className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-5"
            >
              <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
                Add Showtime
              </h2>

              {sections.length === 0 ? (
                <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] p-4 text-sm text-[var(--sc-ink-secondary)] flex flex-wrap items-center justify-between gap-3">
                  <span>This venue has no physical seats yet. Generate seats before creating a showtime.</span>
                  <Link to={`/organizer/venues/${event.venueId}/builder`}>
                    <Button variant="secondary" size="sm">Open Venue Builder</Button>
                  </Link>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="showtime-start"
                        className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                      >
                        Start Date &amp; Time
                      </label>
                      <input
                        id="showtime-start"
                        type="datetime-local"
                        required
                        value={startsAtLocal}
                        onChange={(e) => setStartsAtLocal(e.target.value)}
                        disabled={submittingShowtime}
                        className="w-full px-3.5 py-2 text-sm font-mono bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)]"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="showtime-status"
                        className="block text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                      >
                        Initial Status
                      </label>
                      <select
                        id="showtime-status"
                        value={showtimeStatus}
                        onChange={(e) => setShowtimeStatus(e.target.value as 'ON_SALE' | 'SCHEDULED')}
                        disabled={submittingShowtime}
                        className="w-full px-3.5 py-2 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)]"
                      >
                        <option value="ON_SALE">ON_SALE</option>
                        <option value="SCHEDULED">SCHEDULED</option>
                      </select>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <p className="text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]">
                      Section Prices (INR ₹)
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {sections.map((section) => (
                        <div key={section} className="space-y-1">
                          <label
                            htmlFor={`price-${section}`}
                            className="block text-xs text-[var(--sc-ink-secondary)]"
                          >
                            {section}
                          </label>
                          <input
                            id={`price-${section}`}
                            type="number"
                            min={0}
                            step="1"
                            required
                            value={sectionPricesRupees[section] ?? ''}
                            onChange={(e) =>
                              setSectionPricesRupees((prev) => ({
                                ...prev,
                                [section]: e.target.value,
                              }))
                            }
                            disabled={submittingShowtime}
                            placeholder="1500"
                            className="w-full px-3 py-2 text-sm font-mono bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)]"
                          />
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <Button type="submit" variant="primary" disabled={submittingShowtime}>
                      {submittingShowtime ? 'Creating Showtime…' : 'Create Showtime'}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={submittingShowtime}
                      onClick={() => setShowCreateShowtime(false)}
                    >
                      Cancel
                    </Button>
                  </div>
                </>
              )}
            </form>
          )}

          {/* Showtimes Table */}
          <section className="space-y-4">
            <h2 className="font-editorial text-2xl sm:text-3xl text-[var(--sc-ink-primary)]">
              Showtimes ({showtimes.length})
            </h2>

            {showtimes.length === 0 ? (
              <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-10 text-center space-y-2">
                <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
                  No showtimes scheduled
                </p>
                <p className="text-sm text-[var(--sc-ink-secondary)]">
                  Add a showtime to instantiate seat inventory and prepare this event for publishing.
                </p>
              </div>
            ) : (
              <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="border-b border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] text-[10px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                    <tr>
                      <th className="px-5 py-3 font-medium">Date &amp; Time</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                      <th className="px-5 py-3 font-medium text-right">Available</th>
                      <th className="px-5 py-3 font-medium text-right">Held</th>
                      <th className="px-5 py-3 font-medium text-right">Booked</th>
                      <th className="px-5 py-3 font-medium text-right">Fill Rate</th>
                      <th className="px-5 py-3 font-medium text-right">Monitor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--sc-border-hairline)]">
                    {showtimes.map((st) => (
                      <tr key={st.id} className="hover:bg-[var(--sc-bg-canvas)]/50">
                        <td className="px-5 py-4 font-mono text-xs sm:text-sm text-[var(--sc-ink-primary)] whitespace-nowrap">
                          {formatEventDate(st.startsAt)} • {formatShowTime(st.startsAt)}
                        </td>
                        <td className="px-5 py-4">
                          <Badge tone={st.status === 'ON_SALE' ? 'accent' : 'subtle'}>
                            {st.status}
                          </Badge>
                        </td>
                        <td className="px-5 py-4 text-right font-mono tabular-nums">
                          {st.seatSummary.availableSeats}
                        </td>
                        <td className="px-5 py-4 text-right font-mono tabular-nums">
                          {st.seatSummary.heldSeats}
                        </td>
                        <td className="px-5 py-4 text-right font-mono tabular-nums">
                          {st.seatSummary.bookedSeats}
                        </td>
                        <td className="px-5 py-4 text-right font-mono tabular-nums">
                          {formatPercent(st.seatSummary.fillRatePercent)}
                        </td>
                        <td className="px-5 py-4 text-right">
                          <Link to={`/organizer/shows/${st.id}/monitor`}>
                            <Button variant="secondary" size="sm">
                              <span>Monitor</span>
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
          </section>
        </div>
      )}
    </OrganizerLayout>
  );
}
