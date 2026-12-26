import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, ArrowRight, Calendar, MapPin, RefreshCw } from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EditorialImage } from '../../components/ui/EditorialImage';
import { ApiClientError, isAbortError } from '../../lib/api';
import { fetchPublicEventBySlug } from '../../lib/eventsApi';
import { formatEventDate, formatINR, formatShowTime } from '../../lib/format';
import type { PublicEventDto, PublicShowtimeDto } from '../../types/events';

function formatShowtimePrice(show: PublicShowtimeDto): string {
  if (show.minPriceMinor === null || show.maxPriceMinor === null) {
    return 'Pricing TBA';
  }
  if (show.minPriceMinor === show.maxPriceMinor) {
    return formatINR(show.minPriceMinor);
  }
  return `${formatINR(show.minPriceMinor)} – ${formatINR(show.maxPriceMinor)}`;
}

export function EventDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const [event, setEvent] = useState<PublicEventDto | null>(null);
  const [selectedShowId, setSelectedShowId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!slug) {
      setNotFound(true);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setNotFound(false);
    setErrorMessage(null);

    fetchPublicEventBySlug(slug, controller.signal)
      .then((res) => {
        setEvent(res.event);
        setSelectedShowId(res.event.showtimes[0]?.id ?? '');
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        if (err instanceof ApiClientError && err.status === 404) {
          setNotFound(true);
          setLoading(false);
          return;
        }
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load event details right now.';
        setErrorMessage(msg);
        setLoading(false);
      });

    return () => controller.abort();
  }, [slug, reloadKey]);

  if (loading) {
    return (
      <PageShell>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 grid grid-cols-1 lg:grid-cols-12 gap-10">
          <div className="lg:col-span-7 space-y-6">
            <div className="aspect-[16/10] bg-[var(--sc-bg-subtle)] animate-pulse" />
            <div className="h-10 w-2/3 bg-[var(--sc-bg-subtle)] animate-pulse" />
            <div className="h-24 w-full bg-[var(--sc-bg-subtle)] animate-pulse" />
          </div>
          <div className="lg:col-span-5 h-80 bg-[var(--sc-bg-subtle)] animate-pulse" />
        </div>
      </PageShell>
    );
  }

  if (notFound) {
    return (
      <PageShell>
        <div className="max-w-3xl mx-auto px-4 py-20 text-center">
          <h1 className="font-editorial text-4xl text-[var(--sc-ink-primary)]">
            Performance not found
          </h1>
          <p className="mt-3 text-sm text-[var(--sc-ink-secondary)]">
            The programme listing you requested may be unpublished, archived, or unavailable.
          </p>
          <Link to="/" className="inline-block mt-6">
            <Button variant="secondary">Return to Programme</Button>
          </Link>
        </div>
      </PageShell>
    );
  }

  if (errorMessage || !event) {
    return (
      <PageShell>
        <div className="max-w-xl mx-auto px-4 py-20 text-center space-y-4">
          <AlertCircle className="w-8 h-8 text-[var(--sc-accent)] mx-auto" />
          <h1 className="font-editorial text-3xl text-[var(--sc-ink-primary)]">
            Could not load performance
          </h1>
          <p className="text-sm text-[var(--sc-ink-secondary)]">
            {errorMessage ?? 'Unexpected error.'}
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
              <RefreshCw className="w-4 h-4" /> Retry
            </Button>
            <Link to="/">
              <Button variant="ghost">Back to Programme</Button>
            </Link>
          </div>
        </div>
      </PageShell>
    );
  }

  const activeShow =
    event.showtimes.find((s) => s.id === selectedShowId) ?? event.showtimes[0] ?? null;

  return (
    <PageShell activeCity={event.venue.city}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)] mb-6"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Programme
        </Link>

        {/* Top Editorial Split */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          {/* Left: Event Story & Visual */}
          <div className="lg:col-span-7 space-y-8">
            <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] overflow-hidden">
              <div className="aspect-[16/10] w-full overflow-hidden">
                <EditorialImage
                  alt={event.title}
                  category={event.category}
                  className="w-full h-full"
                />
              </div>
            </div>

            <div className="space-y-4">
              <Badge tone="accent">{event.category}</Badge>
              <h1 className="font-editorial text-4xl sm:text-5xl leading-[1.06] text-[var(--sc-ink-primary)]">
                {event.title}
              </h1>
            </div>

            <div className="border-t border-[var(--sc-border-hairline)] pt-6 space-y-4">
              <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
                Programme Notes
              </h2>
              <p className="text-sm sm:text-base text-[var(--sc-ink-secondary)] leading-relaxed whitespace-pre-line">
                {event.description}
              </p>
            </div>
          </div>

          {/* Right: Venue & Showtime Selector */}
          <aside className="lg:col-span-5 lg:sticky lg:top-24 space-y-6">
            <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-6">
              {/* Venue Block */}
              <div className="pb-5 border-b border-[var(--sc-border-hairline)]">
                <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)] mb-2">
                  Venue
                </p>
                <div className="flex items-start gap-2.5">
                  <MapPin className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-1" />
                  <div>
                    <p className="font-semibold text-[var(--sc-ink-primary)]">
                      {event.venue.name}, {event.venue.city}
                    </p>
                    <p className="text-xs text-[var(--sc-ink-secondary)] mt-0.5">
                      {event.venue.address}
                    </p>
                  </div>
                </div>
              </div>

              {/* Showtime Selector */}
              <div className="space-y-3">
                <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                  Select Showtime
                </p>

                {event.showtimes.length === 0 ? (
                  <div className="p-4 border border-dashed border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)]/50 text-xs text-[var(--sc-ink-secondary)]">
                    No upcoming showtimes are currently scheduled for this performance.
                  </div>
                ) : (
                  <div className="space-y-2.5" role="radiogroup" aria-label="Showtimes">
                    {event.showtimes.map((show) => {
                      const isSelected = show.id === activeShow?.id;
                      return (
                        <button
                          key={show.id}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          onClick={() => setSelectedShowId(show.id)}
                          className={`w-full text-left p-4 border rounded-[var(--sc-radius-sm)] transition-colors cursor-pointer ${
                            isSelected
                              ? 'border-[var(--sc-border-strong)] bg-[var(--sc-bg-canvas)]'
                              : 'border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] hover:border-[var(--sc-ink-muted)]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--sc-ink-primary)]">
                              <Calendar className="w-3.5 h-3.5 text-[var(--sc-accent)]" />
                              {formatEventDate(show.startsAt)}
                            </span>
                            <span className="font-mono text-xs font-medium text-[var(--sc-ink-primary)]">
                              {formatShowTime(show.startsAt)}
                            </span>
                          </div>

                          <div className="mt-2 flex items-center justify-between text-xs text-[var(--sc-ink-secondary)]">
                            <span className="font-mono uppercase text-[10px] tracking-wider">
                              {show.status.replace('_', ' ')}
                            </span>
                            <span className="font-mono tabular-nums">
                              {formatShowtimePrice(show)}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Primary CTA */}
              {activeShow && (
                <div className="pt-2 space-y-3">
                  <Link
                    to={`/events/${event.slug}/shows/${activeShow.id}/seats`}
                    className="block"
                  >
                    <Button variant="accent" size="lg" className="w-full">
                      Select Seats on Floorplan
                      <ArrowRight className="w-4 h-4" />
                    </Button>
                  </Link>
                  <p className="text-[11px] font-mono text-center text-[var(--sc-ink-muted)]">
                    Hold duration: {Math.round(activeShow.holdDurationSeconds / 60)} min • Max 6 seats
                  </p>
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>
    </PageShell>
  );
}
