import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, ArrowUpRight, Calendar, MapPin, RefreshCw, Search, X } from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EditorialImage } from '../../components/ui/EditorialImage';
import type { CityName, EventCategory } from './types';
import { ApiClientError, isAbortError } from '../../lib/api';
import { fetchPublicEvents } from '../../lib/eventsApi';
import { formatEventDate, formatINR, formatShowTime } from '../../lib/format';
import type { PaginationMeta, PublicEventDto } from '../../types/events';

const CITIES: CityName[] = ['All Cities', 'Mumbai', 'Bengaluru', 'New Delhi', 'Kolkata'];
const PAGE_LIMIT = 12;
const CATEGORY_SCAN_LIMIT = 50;

function mergeUniqueCategories(sources: Iterable<string>): EventCategory[] {
  const seen = new Map<string, string>();
  for (const raw of sources) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (key === 'all') continue;
    if (!seen.has(key)) {
      seen.set(key, trimmed);
    }
  }
  const sorted = Array.from(seen.values()).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
  return ['All', ...sorted];
}

function getPriceRangeLabel(event: PublicEventDto): string {
  const priced = event.showtimes.filter(
    (s): s is typeof s & { minPriceMinor: number; maxPriceMinor: number } =>
      s.minPriceMinor !== null && s.maxPriceMinor !== null,
  );
  if (priced.length === 0) return 'Pricing TBA';
  const min = Math.min(...priced.map((s) => s.minPriceMinor));
  const max = Math.max(...priced.map((s) => s.maxPriceMinor));
  return min === max ? formatINR(min) : `${formatINR(min)} – ${formatINR(max)}`;
}

export function DiscoveryPage() {
  const [selectedCity, setSelectedCity] = useState<CityName>('All Cities');
  const [selectedCategory, setSelectedCategory] = useState<EventCategory>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);

  const [events, setEvents] = useState<PublicEventDto[]>([]);
  const [catalogCategories, setCatalogCategories] = useState<string[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: PAGE_LIMIT,
    total: 0,
    totalPages: 0,
  });
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetchPublicEvents({ page: 1, limit: CATEGORY_SCAN_LIMIT }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setCatalogCategories(res.events.map((event) => event.category));
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
      });
    return () => controller.abort();
  }, [reloadKey]);

  const categories = useMemo(
    () =>
      mergeUniqueCategories([
        ...catalogCategories,
        ...events.map((event) => event.category),
        ...(selectedCategory !== 'All' ? [selectedCategory] : []),
      ]),
    [catalogCategories, events, selectedCategory],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setErrorMessage(null);

    fetchPublicEvents(
      {
        page,
        limit: PAGE_LIMIT,
        city: selectedCity === 'All Cities' ? undefined : selectedCity,
        category: selectedCategory === 'All' ? undefined : selectedCategory,
        q: debouncedQuery || undefined,
      },
      controller.signal,
    )
      .then((res) => {
        setEvents(res.events);
        setPagination(res.pagination);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load performances right now. Please try again.';
        setErrorMessage(msg);
        setLoading(false);
      });

    return () => controller.abort();
  }, [page, selectedCity, selectedCategory, debouncedQuery, reloadKey]);

  const handleCityChange = (city: CityName) => {
    setSelectedCity(city);
    setPage(1);
  };

  const handleCategoryChange = (category: EventCategory) => {
    setSelectedCategory(category);
    setPage(1);
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    setPage(1);
  };

  const resetFilters = () => {
    setSelectedCity('All Cities');
    setSelectedCategory('All');
    setSearchQuery('');
    setDebouncedQuery('');
    setPage(1);
  };

  const hasActiveFilters =
    selectedCity !== 'All Cities' || selectedCategory !== 'All' || debouncedQuery.length > 0;

  const leadEvent = events[0];
  const remainingEvents = events.slice(1);

  return (
    <PageShell activeCity={selectedCity === 'All Cities' ? 'India' : selectedCity}>
      {/* Editorial Masthead & Filter Bar */}
      <section className="border-b border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div>
              <p className="text-[11px] font-mono uppercase tracking-[0.18em] text-[var(--sc-accent)] mb-2">
                Live Programme
              </p>
              <h1 className="font-editorial text-4xl sm:text-5xl lg:text-6xl tracking-tight text-[var(--sc-ink-primary)] leading-[1.03]">
                Live performances, curated for the room.
              </h1>
            </div>

            {/* City & Search Controls */}
            <div className="flex flex-col sm:flex-row gap-3 w-full lg:w-auto">
              <label className="relative flex-1 sm:w-72">
                <span className="sr-only">Search events or venues</span>
                <Search className="w-4 h-4 text-[var(--sc-ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  placeholder="Search events, venues, cities…"
                  className="w-full pl-9 pr-8 py-2.5 text-sm bg-[var(--sc-bg-canvas)] border border-[var(--sc-border-hairline)] rounded-[var(--sc-radius-sm)] text-[var(--sc-ink-primary)] placeholder:text-[var(--sc-ink-muted)] focus:border-[var(--sc-border-strong)] focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => handleSearchChange('')}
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
                  onChange={(e) => handleCityChange(e.target.value as CityName)}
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
            className="mt-7 flex flex-wrap items-center gap-2"
          >
            {categories.map((category) => {
              const active = selectedCategory === category;
              return (
                <button
                  key={category}
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleCategoryChange(category)}
                  className={`px-3.5 py-1.5 text-xs font-medium whitespace-nowrap rounded-[var(--sc-radius-xs)] border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sc-accent)] focus-visible:ring-offset-1 ${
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
        {loading ? (
          <div className="space-y-10" aria-label="Loading performances">
            <div className="grid grid-cols-1 lg:grid-cols-12 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]">
              <div className="lg:col-span-7 min-h-[300px] sm:min-h-[380px] bg-[var(--sc-bg-subtle)] animate-pulse" />
              <div className="lg:col-span-5 p-8 space-y-5">
                <div className="h-4 w-28 bg-[var(--sc-bg-subtle)] animate-pulse" />
                <div className="h-10 w-3/4 bg-[var(--sc-bg-subtle)] animate-pulse" />
                <div className="h-20 w-full bg-[var(--sc-bg-subtle)] animate-pulse" />
                <div className="h-11 w-48 bg-[var(--sc-bg-subtle)] animate-pulse mt-6" />
              </div>
            </div>
          </div>
        ) : errorMessage ? (
          <div
            role="alert"
            className="border border-[var(--sc-accent)] bg-[var(--sc-bg-paper)] p-10 text-center max-w-xl mx-auto space-y-4"
          >
            <AlertCircle className="w-7 h-7 text-[var(--sc-accent)] mx-auto" />
            <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
              Could not load programme
            </p>
            <p className="text-sm text-[var(--sc-ink-secondary)]">{errorMessage}</p>
            <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
              <RefreshCw className="w-4 h-4" /> Retry
            </Button>
          </div>
        ) : events.length === 0 ? (
          <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-12 text-center max-w-xl mx-auto">
            <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
              {hasActiveFilters
                ? 'No performances match your selection'
                : 'No upcoming performances are published yet'}
            </p>
            <p className="mt-2 text-sm text-[var(--sc-ink-secondary)]">
              {hasActiveFilters
                ? 'Try clearing your search query or switching back to all cities and categories.'
                : 'Published events from organizers will appear here as soon as showtimes go live.'}
            </p>
            {hasActiveFilters && (
              <Button variant="secondary" className="mt-6" onClick={resetFilters}>
                Reset Filters
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-16">
            {/* Lead Editorial Position */}
            {leadEvent && (
              <section aria-labelledby="lead-event-heading">
                <div className="grid grid-cols-1 lg:grid-cols-12 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)]">
                  <div className="lg:col-span-7 relative min-h-[280px] sm:min-h-[380px] overflow-hidden border-b lg:border-b-0 lg:border-r border-[var(--sc-border-hairline)]">
                    <EditorialImage
                      alt={leadEvent.title}
                      category={leadEvent.category}
                      className="w-full h-full absolute inset-0"
                    />
                  </div>

                  <div className="lg:col-span-5 p-6 sm:p-10 flex flex-col justify-between gap-8">
                    <div>
                      <div className="flex items-center justify-between gap-3 mb-4">
                        <Badge tone="accent">{leadEvent.category}</Badge>
                        <span className="text-xs font-mono text-[var(--sc-ink-secondary)] tabular-nums">
                          {getPriceRangeLabel(leadEvent)}
                        </span>
                      </div>

                      <h2
                        id="lead-event-heading"
                        className="font-editorial text-3xl sm:text-4xl lg:text-[42px] leading-[1.08] text-[var(--sc-ink-primary)]"
                      >
                        {leadEvent.title}
                      </h2>

                      <p className="mt-4 text-sm sm:text-base text-[var(--sc-ink-secondary)] leading-relaxed line-clamp-3">
                        {leadEvent.description}
                      </p>
                    </div>

                    <div className="space-y-5 pt-6 border-t border-[var(--sc-border-hairline)]">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-[var(--sc-ink-secondary)]">
                        <div className="flex items-start gap-2">
                          <MapPin className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
                          <div>
                            <p className="font-medium text-[var(--sc-ink-primary)]">
                              {leadEvent.venue.name}
                            </p>
                            <p>{leadEvent.venue.city}</p>
                          </div>
                        </div>

                        <div className="flex items-start gap-2">
                          <Calendar className="w-4 h-4 text-[var(--sc-ink-primary)] shrink-0 mt-0.5" />
                          <div>
                            {leadEvent.showtimes[0] ? (
                              <>
                                <p className="font-medium text-[var(--sc-ink-primary)]">
                                  {formatEventDate(leadEvent.showtimes[0].startsAt)}
                                </p>
                                <p className="font-mono">
                                  {leadEvent.showtimes.length} upcoming showtime
                                  {leadEvent.showtimes.length > 1 ? 's' : ''}
                                </p>
                              </>
                            ) : (
                              <p className="font-mono text-[var(--sc-ink-muted)]">
                                Showtimes TBA
                              </p>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <Link to={`/events/${leadEvent.slug}`} className="flex-1 sm:flex-none">
                          <Button variant="accent" size="lg" className="w-full sm:w-auto">
                            View Programme &amp; Showtimes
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
            {remainingEvents.length > 0 && (
              <section aria-labelledby="programme-heading" className="space-y-8">
                <div className="flex items-baseline justify-between border-b border-[var(--sc-border-hairline)] pb-3">
                  <h2
                    id="programme-heading"
                    className="font-editorial text-2xl sm:text-3xl text-[var(--sc-ink-primary)]"
                  >
                    Upcoming in the Season
                  </h2>
                  <span className="text-xs font-mono text-[var(--sc-ink-muted)]">
                    {pagination.total} published listing{pagination.total === 1 ? '' : 's'}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
                  {remainingEvents.slice(0, 2).map((event, idx) => (
                    <article
                      key={event.id}
                      className={`${
                        idx === 0 ? 'md:col-span-7' : 'md:col-span-5'
                      } border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] flex flex-col justify-between group`}
                    >
                      <div>
                        <Link
                          to={`/events/${event.slug}`}
                          className="block relative h-52 sm:h-60 overflow-hidden border-b border-[var(--sc-border-hairline)]"
                        >
                          <EditorialImage
                            alt={event.title}
                            category={event.category}
                            className="w-full h-full"
                          />
                        </Link>

                        <div className="p-6">
                          <div className="flex items-center justify-between gap-2 mb-3">
                            <Badge tone="subtle">{event.category}</Badge>
                            <span className="text-xs font-mono text-[var(--sc-ink-secondary)] tabular-nums">
                              {getPriceRangeLabel(event)}
                            </span>
                          </div>
                          <Link to={`/events/${event.slug}`}>
                            <h3 className="font-editorial text-2xl sm:text-[26px] leading-snug text-[var(--sc-ink-primary)] group-hover:text-[var(--sc-accent)] transition-colors">
                              {event.title}
                            </h3>
                          </Link>
                          <p className="mt-2 text-sm text-[var(--sc-ink-secondary)] line-clamp-2">
                            {event.description}
                          </p>
                        </div>
                      </div>

                      <div className="px-6 py-4 border-t border-[var(--sc-border-hairline)] flex items-center justify-between text-xs text-[var(--sc-ink-secondary)]">
                        <span>
                          {event.venue.name},{' '}
                          <strong className="text-[var(--sc-ink-primary)]">{event.venue.city}</strong>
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

                {remainingEvents.length > 2 && (
                  <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] divide-y divide-[var(--sc-border-hairline)]">
                    {remainingEvents.slice(2).map((event) => {
                      const nextShow = event.showtimes[0];
                      return (
                        <div
                          key={event.id}
                          className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[var(--sc-bg-canvas)]/60 transition-colors"
                        >
                          <div className="flex items-start sm:items-center gap-5">
                            <div className="w-24 shrink-0 font-mono text-xs text-[var(--sc-ink-secondary)]">
                              {nextShow ? (
                                <>
                                  <p className="text-[var(--sc-ink-primary)] font-medium">
                                    {formatEventDate(nextShow.startsAt).split(',')[0]}
                                  </p>
                                  <p>{formatShowTime(nextShow.startsAt)}</p>
                                </>
                              ) : (
                                <p className="text-[var(--sc-ink-muted)]">TBA</p>
                              )}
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
                                View Event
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

            {/* Pagination Controls */}
            {pagination.totalPages > 1 && (
              <nav
                aria-label="Pagination"
                className="flex items-center justify-between border-t border-[var(--sc-border-hairline)] pt-6"
              >
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={pagination.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <span className="text-xs font-mono text-[var(--sc-ink-secondary)] tabular-nums">
                  Page {pagination.page} of {pagination.totalPages}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </nav>
            )}
          </div>
        )}
      </div>
    </PageShell>
  );
}
