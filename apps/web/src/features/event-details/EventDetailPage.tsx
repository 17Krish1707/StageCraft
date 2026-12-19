import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Calendar, Clock, Globe, Info, MapPin, ShieldAlert } from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EditorialImage } from '../../components/ui/EditorialImage';
import { findEventBySlug } from '../../data/mockEvents';
import { formatEventDate, formatINR, formatShowTime } from '../../lib/format';

export function EventDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const event = slug ? findEventBySlug(slug) : undefined;
  const [selectedShowId, setSelectedShowId] = useState<string>(
    event?.showtimes[0]?.id ?? '',
  );

  if (!event) {
    return (
      <PageShell>
        <div className="max-w-3xl mx-auto px-4 py-20 text-center">
          <h1 className="font-editorial text-4xl text-[var(--sc-ink-primary)]">
            Performance not found
          </h1>
          <p className="mt-3 text-sm text-[var(--sc-ink-secondary)]">
            The programme listing you requested may have moved or been archived.
          </p>
          <Link to="/" className="inline-block mt-6">
            <Button variant="secondary">Return to Programme</Button>
          </Link>
        </div>
      </PageShell>
    );
  }

  const activeShow =
    event.showtimes.find((s) => s.id === selectedShowId) ?? event.showtimes[0];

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
                  src={event.imageUrl}
                  alt={event.title}
                  fallbackTone={event.fallbackTone}
                  className="w-full h-full"
                />
              </div>
            </div>

            <div className="space-y-4">
              <Badge tone="accent">{event.category}</Badge>
              <h1 className="font-editorial text-4xl sm:text-5xl leading-[1.06] text-[var(--sc-ink-primary)]">
                {event.title}
              </h1>
              <p className="text-base sm:text-lg text-[var(--sc-ink-secondary)] leading-relaxed">
                {event.subtitle}
              </p>
            </div>

            <div className="border-t border-[var(--sc-border-hairline)] pt-6 space-y-4">
              <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
                Programme Notes
              </h2>
              <p className="text-sm sm:text-base text-[var(--sc-ink-secondary)] leading-relaxed">
                {event.description}
              </p>
              <div className="flex items-start gap-2.5 p-4 bg-[var(--sc-bg-subtle)] border border-[var(--sc-border-hairline)] text-xs text-[var(--sc-ink-secondary)]">
                <Info className="w-4 h-4 text-[var(--sc-ink-primary)] shrink-0 mt-0.5" />
                <span>{event.editorialNote}</span>
              </div>
            </div>

            {/* Useful Event Metadata */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-[var(--sc-border-hairline)] pt-6">
              <div className="p-4 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]">
                <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[var(--sc-ink-muted)]">
                  <Clock className="w-3.5 h-3.5" /> Duration
                </div>
                <p className="mt-1.5 text-sm font-medium text-[var(--sc-ink-primary)]">
                  {event.durationMinutes} minutes
                </p>
              </div>
              <div className="p-4 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]">
                <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[var(--sc-ink-muted)]">
                  <Globe className="w-3.5 h-3.5" /> Language
                </div>
                <p className="mt-1.5 text-sm font-medium text-[var(--sc-ink-primary)]">
                  {event.language}
                </p>
              </div>
              <div className="p-4 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]">
                <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[var(--sc-ink-muted)]">
                  <ShieldAlert className="w-3.5 h-3.5" /> Advisory
                </div>
                <p className="mt-1.5 text-sm font-medium text-[var(--sc-ink-primary)]">
                  {event.ageAdvisory}
                </p>
              </div>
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
                    <p className="text-[11px] font-mono text-[var(--sc-ink-muted)] mt-1.5">
                      {event.venue.capacityLabel}
                    </p>
                  </div>
                </div>
              </div>

              {/* Showtime Selector */}
              <div className="space-y-3">
                <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                  Select Showtime
                </p>
                <div className="space-y-2.5" role="radiogroup" aria-label="Showtimes">
                  {event.showtimes.map((show) => {
                    const isSelected = show.id === activeShow.id;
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
                          <span>{show.hallLabel}</span>
                          <span className="font-mono tabular-nums">
                            {formatINR(show.minPriceMinor)} – {formatINR(show.maxPriceMinor)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Primary CTA */}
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
                  {activeShow.availableCount} seats available in mock preview • Max 6 seats per selection
                </p>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </PageShell>
  );
}
