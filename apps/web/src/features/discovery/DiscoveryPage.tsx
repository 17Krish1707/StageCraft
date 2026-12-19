import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Calendar, MapPin, Search, X } from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EditorialImage } from '../../components/ui/EditorialImage';
import { MOCK_EVENTS } from '../../data/mockEvents';
import type { CityName, EventCategory, EventItem } from '../../data/types';
import { formatEventDate, formatINR, formatShowTime } from '../../lib/format';

const CITIES: CityName[] = ['All Cities', 'Mumbai', 'Bengaluru', 'New Delhi', 'Kolkata'];
const CATEGORIES: EventCategory[] = [
  'All',
  'Classical & Jazz',
  'Theater',
  'Indie Live',
  'Talks & Essays',
];

function getPriceRangeLabel(event: EventItem): string {
  const mins = event.showtimes.map((s) => s.minPriceMinor);
  const maxs = event.showtimes.map((s) => s.maxPriceMinor);
  const min = Math.min(...mins);
  const max = Math.max(...maxs);
  return min === max ? formatINR(min) : `${formatINR(min)} – ${formatINR(max)}`;
}

export function DiscoveryPage() {
  const [selectedCity, setSelectedCity] = useState<CityName>('All Cities');
  const [selectedCategory, setSelectedCategory] = useState<EventCategory>('All');
  const [searchQuery, setSearchQuery] = useState('');

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return MOCK_EVENTS.filter((event) => {
      const cityMatch = selectedCity === 'All Cities' || event.venue.city === selectedCity;
      const categoryMatch = selectedCategory === 'All' || event.category === selectedCategory;
      const queryMatch =
        !q ||
        event.title.toLowerCase().includes(q) ||
        event.subtitle.toLowerCase().includes(q) ||
        event.venue.name.toLowerCase().includes(q) ||
        event.venue.city.toLowerCase().includes(q);
      return cityMatch && categoryMatch && queryMatch;
    });
  }, [selectedCity, selectedCategory, searchQuery]);

  const featuredEvent = filteredEvents.find((e) => e.featured) ?? filteredEvents[0];
  const secondaryEvents = filteredEvents.filter((e) => e.id !== featuredEvent?.id);

  const resetFilters = () => {
    setSelectedCity('All Cities');
    setSelectedCategory('All');
    setSearchQuery('');
  };

  return (
    <PageShell activeCity={selectedCity === 'All Cities' ? 'India' : selectedCity}>
      {/* Editorial Masthead & Filter Bar */}
      <section className="border-b border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div>
              <p className="text-[11px] font-mono uppercase tracking-[0.18em] text-[var(--sc-accent)] mb-2">
                Winter Programme • December 2026
              </p>
              <h1 className="font-editorial text-4xl sm:text-5xl lg:text-6xl tracking-tight text-[var(--sc-ink-primary)] leading-[1.03]">
                Live performances, curated for the room.
              </h1>
            </div>

            {/* City & Search Controls */}
            <div className="flex flex-col sm:flex-row gap-3 w-full lg:w-auto">
              <label className="relative flex-1 sm:w-64">
                <span className="sr-only">Search events or venues</span>
                <Search className="w-4 h-4 text-[var(--sc-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search performance or venue..."
                  className="w-full pl-9 pr-8 py-2.5 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)] rounded-[var(--sc-radius-sm)] text-[var(--sc-ink-primary)] placeholder:text-[var(--sc-ink-muted)] focus:border-[var(--sc-border-strong)] focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--sc-ink-muted)] hover:text-[var(--sc-ink-primary)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </label>

              <label className="relative">
                <span className="sr-only">Select city</span>
                <select
                  value={selectedCity}
                  onChange={(e) => setSelectedCity(e.target.value as CityName)}
                  className="w-full sm:w-44 px-3 py-2.5 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)] rounded-[var(--sc-radius-sm)] text-[var(--sc-ink-primary)] focus:border-[var(--sc-border-strong)] focus:outline-none cursor-pointer"
                >
                  {CITIES.map((city) => (
                    <option key={city} value={city}>
                      {city}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {/* Category Navigation */}
          <div
            role="tablist"
            aria-label="Event categories"
            className="mt-7 flex items-center gap-2 overflow-x-auto pb-1"
          >
            {CATEGORIES.map((category) => {
              const active = selectedCategory === category;
              return (
                <button
                  key={category}
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelectedCategory(category)}
                  className={`px-3.5 py-1.5 text-xs font-medium whitespace-nowrap rounded-[var(--sc-radius-xs)] border transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--sc-bg-ink)] text-[var(--sc-ink-inverse)] border-[var(--sc-bg-ink)]'
                      : 'bg-transparent text-[var(--sc-ink-secondary)] border-[var(--sc-border-hairline)] hover:border-[var(--sc-border-strong)] hover:text-[var(--sc-ink-primary)]'
                  }`}
                >
                  {category}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14">
        {filteredEvents.length === 0 ? (
          <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-12 text-center max-w-xl mx-auto">
            <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
              No performances match your selection
            </p>
            <p className="mt-2 text-sm text-[var(--sc-ink-secondary)]">
              Try clearing your search query or switching back to all cities and categories.
            </p>
            <Button variant="secondary" className="mt-6" onClick={resetFilters}>
              Reset Filters
            </Button>
          </div>
        ) : (
          <div className="space-y-16">
            {/* Featured Hero */}
            {featuredEvent && (
              <section aria-labelledby="featured-heading">
                <div className="grid grid-cols-1 lg:grid-cols-12 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]">
                  <div className="lg:col-span-7 relative min-h-[300px] sm:min-h-[420px] overflow-hidden border-b lg:border-b-0 lg:border-r border-[var(--sc-border-hairline)]">
                    <EditorialImage
                      src={featuredEvent.imageUrl}
                      alt={featuredEvent.title}
                      fallbackTone={featuredEvent.fallbackTone}
                      className="w-full h-full absolute inset-0"
                    />
                    <div className="absolute top-4 left-4">
                      <Badge tone="outline">Featured Programme</Badge>
                    </div>
                  </div>

                  <div className="lg:col-span-5 p-6 sm:p-10 flex flex-col justify-between gap-8">
                    <div>
                      <div className="flex items-center justify-between gap-3 mb-4">
                        <Badge tone="accent">{featuredEvent.category}</Badge>
                        <span className="text-xs font-mono text-[var(--sc-ink-secondary)] tabular-nums">
                          {getPriceRangeLabel(featuredEvent)}
                        </span>
                      </div>

                      <h2
                        id="featured-heading"
                        className="font-editorial text-3xl sm:text-4xl lg:text-[42px] leading-[1.08] text-[var(--sc-ink-primary)]"
                      >
                        {featuredEvent.title}
                      </h2>

                      <p className="mt-4 text-sm sm:text-base text-[var(--sc-ink-secondary)] leading-relaxed">
                        {featuredEvent.subtitle}
                      </p>
                    </div>

                    <div className="space-y-5 pt-6 border-t border-[var(--sc-border-hairline)]">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-[var(--sc-ink-secondary)]">
                        <div className="flex items-start gap-2">
                          <MapPin className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
                          <div>
                            <p className="font-medium text-[var(--sc-ink-primary)]">
                              {featuredEvent.venue.name}
                            </p>
                            <p>{featuredEvent.venue.city}</p>
                          </div>
                        </div>

                        <div className="flex items-start gap-2">
                          <Calendar className="w-4 h-4 text-[var(--sc-ink-primary)] shrink-0 mt-0.5" />
                          <div>
                            <p className="font-medium text-[var(--sc-ink-primary)]">
                              {formatEventDate(featuredEvent.showtimes[0].startsAt)}
                            </p>
                            <p className="font-mono">
                              {featuredEvent.showtimes.length} showtime
                              {featuredEvent.showtimes.length > 1 ? 's' : ''}
                            </p>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <Link to={`/events/${featuredEvent.slug}`} className="flex-1 sm:flex-none">
                          <Button variant="accent" size="lg" className="w-full sm:w-auto">
                            View Programme &amp; Seats
                            <ArrowUpRight className="w-4 h-4" />
                          </Button>
                        </Link>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* Asymmetric Editorial Grid + Chronological Schedule */}
            {secondaryEvents.length > 0 && (
              <section aria-labelledby="programme-heading" className="space-y-8">
                <div className="flex items-baseline justify-between border-b border-[var(--sc-border-hairline)] pb-3">
                  <h2
                    id="programme-heading"
                    className="font-editorial text-2xl sm:text-3xl text-[var(--sc-ink-primary)]"
                  >
                    Upcoming in the Season
                  </h2>
                  <span className="text-xs font-mono text-[var(--sc-ink-muted)]">
                    {secondaryEvents.length} listing{secondaryEvents.length > 1 ? 's' : ''}
                  </span>
                </div>

                {/* Top Asymmetric Pair */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
                  {secondaryEvents.slice(0, 2).map((event, idx) => (
                    <article
                      key={event.id}
                      className={`${
                        idx === 0 ? 'md:col-span-7' : 'md:col-span-5'
                      } border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] flex flex-col justify-between group`}
                    >
                      <div>
                        <Link
                          to={`/events/${event.slug}`}
                          className="block relative h-60 sm:h-64 overflow-hidden border-b border-[var(--sc-border-hairline)]"
                        >
                          <EditorialImage
                            src={event.imageUrl}
                            alt={event.title}
                            fallbackTone={event.fallbackTone}
                            className="w-full h-full transition-transform duration-500 group-hover:scale-[1.02]"
                          />
                        </Link>

                        <div className="p-6">
                          <div className="flex items-center justify-between gap-2 mb-3">
                            <Badge tone="subtle">{event.category}</Badge>
                            <span className="text-xs font-mono text-[var(--sc-ink-secondary)] tabular-nums">
                              From {formatINR(event.showtimes[0].minPriceMinor)}
                            </span>
                          </div>
                          <Link to={`/events/${event.slug}`}>
                            <h3 className="font-editorial text-2xl sm:text-[26px] leading-snug text-[var(--sc-ink-primary)] group-hover:text-[var(--sc-accent)] transition-colors">
                              {event.title}
                            </h3>
                          </Link>
                          <p className="mt-2 text-sm text-[var(--sc-ink-secondary)] line-clamp-2">
                            {event.subtitle}
                          </p>
                        </div>
                      </div>

                      <div className="px-6 py-4 border-t border-[var(--sc-border-hairline)] flex items-center justify-between text-xs text-[var(--sc-ink-secondary)]">
                        <span>
                          {event.venue.name}, <strong className="text-[var(--sc-ink-primary)]">{event.venue.city}</strong>
                        </span>
                        <Link
                          to={`/events/${event.slug}`}
                          className="font-mono uppercase tracking-wider text-[var(--sc-ink-primary)] hover:text-[var(--sc-accent)] inline-flex items-center gap-1"
                        >
                          Details <ArrowUpRight className="w-3.5 h-3.5" />
                        </Link>
                      </div>
                    </article>
                  ))}
                </div>

                {/* Structured Chronological Schedule Rows */}
                {secondaryEvents.length > 2 && (
                  <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] divide-y divide-[var(--sc-border-hairline)]">
                    {secondaryEvents.slice(2).map((event) => {
                      const nextShow = event.showtimes[0];
                      return (
                        <div
                          key={event.id}
                          className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[var(--sc-bg-canvas)]/60 transition-colors"
                        >
                          <div className="flex items-start sm:items-center gap-5">
                            <div className="w-24 shrink-0 font-mono text-xs text-[var(--sc-ink-secondary)]">
                              <p className="text-[var(--sc-ink-primary)] font-medium">
                                {formatEventDate(nextShow.startsAt).split(',')[0]}
                              </p>
                              <p>{formatShowTime(nextShow.startsAt)}</p>
                            </div>
                            <div>
                              <div className="flex items-center gap-2 mb-1">
                                <Badge tone="subtle">{event.category}</Badge>
                                <span className="text-xs text-[var(--sc-ink-secondary)]">
                                  {event.venue.name} • {event.venue.city}
                                </span>
                              </div>
                              <Link to={`/events/${event.slug}`}>
                                <h3 className="font-editorial text-xl sm:text-2xl text-[var(--sc-ink-primary)] hover:text-[var(--sc-accent)] transition-colors">
                                  {event.title}
                                </h3>
                              </Link>
                            </div>
                          </div>

                          <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
                            <span className="font-mono text-sm text-[var(--sc-ink-primary)] tabular-nums">
                              {getPriceRangeLabel(event)}
                            </span>
                            <Link to={`/events/${event.slug}`}>
                              <Button variant="secondary" size="sm">
                                Select Showtime
                              </Button>
                            </Link>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </PageShell>
  );
}
