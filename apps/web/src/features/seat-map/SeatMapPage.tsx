import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Calendar, Info, MapPin, RefreshCw } from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Button } from '../../components/ui/Button';
import { getMockSeatMap } from './prototype/mockSeatLayout';
import type { SeatNode } from './types';
import { ApiClientError, isAbortError } from '../../lib/api';
import { fetchPublicEventBySlug } from '../../lib/eventsApi';
import { formatEventDate, formatShowTime } from '../../lib/format';
import type { PublicEventDto } from '../../types/events';
import { BookingSummaryRail } from './BookingSummaryRail';
import { SeatLegend } from './SeatLegend';
import { SeatMapCanvas } from './SeatMapCanvas';

const MAX_SEATS_PER_SELECTION = 6;

export function SeatMapPage() {
  const { slug, showId } = useParams<{ slug: string; showId: string }>();

  const [event, setEvent] = useState<PublicEventDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [selectedSeatIds, setSelectedSeatIds] = useState<string[]>([]);
  const [limitWarning, setLimitWarning] = useState(false);
  const [prototypeNoticeVisible, setPrototypeNoticeVisible] = useState(false);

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
            : 'Unable to load showtime details right now.';
        setErrorMessage(msg);
        setLoading(false);
      });

    return () => controller.abort();
  }, [slug, reloadKey]);

  const showtime = event?.showtimes.find((s) => s.id === showId) ?? null;

  const seatMap = useMemo(
    () => (showtime ? getMockSeatMap(showtime.id) : null),
    [showtime],
  );

  if (loading) {
    return (
      <PageShell>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-6">
          <div className="h-16 w-1/2 bg-[var(--sc-bg-subtle)] animate-pulse" />
          <div className="h-96 w-full bg-[var(--sc-bg-subtle)] animate-pulse" />
        </div>
      </PageShell>
    );
  }

  if (errorMessage) {
    return (
      <PageShell>
        <div className="max-w-xl mx-auto px-4 py-20 text-center space-y-4">
          <AlertCircle className="w-8 h-8 text-[var(--sc-accent)] mx-auto" />
          <h1 className="font-editorial text-3xl">Could not load showtime</h1>
          <p className="text-sm text-[var(--sc-ink-secondary)]">{errorMessage}</p>
          <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
            <RefreshCw className="w-4 h-4" /> Retry
          </Button>
        </div>
      </PageShell>
    );
  }

  if (notFound || !event || !showtime || !seatMap) {
    return (
      <PageShell>
        <div className="max-w-3xl mx-auto px-4 py-20 text-center">
          <h1 className="font-editorial text-4xl">Showtime not found</h1>
          <p className="mt-2 text-sm text-[var(--sc-ink-secondary)]">
            This showtime may have passed, closed, or does not exist.
          </p>
          <Link to="/" className="inline-block mt-6">
            <Button variant="secondary">Return to Programme</Button>
          </Link>
        </div>
      </PageShell>
    );
  }

  const selectedSeats = seatMap.seats.filter((s) => selectedSeatIds.includes(s.id));

  const handleToggleSeat = (seat: SeatNode) => {
    if (seat.status !== 'AVAILABLE') return;

    setPrototypeNoticeVisible(false);
    setSelectedSeatIds((prev) => {
      if (prev.includes(seat.id)) {
        setLimitWarning(false);
        return prev.filter((id) => id !== seat.id);
      }
      if (prev.length >= MAX_SEATS_PER_SELECTION) {
        setLimitWarning(true);
        return prev;
      }
      setLimitWarning(false);
      return [...prev, seat.id];
    });
  };

  const handleRemoveSeat = (seatId: string) => {
    setLimitWarning(false);
    setPrototypeNoticeVisible(false);
    setSelectedSeatIds((prev) => prev.filter((id) => id !== seatId));
  };

  const handleClearAll = () => {
    setLimitWarning(false);
    setPrototypeNoticeVisible(false);
    setSelectedSeatIds([]);
  };

  return (
    <PageShell activeCity={event.venue.city}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-6">
        {/* Top Context Bar */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[var(--sc-border-hairline)] pb-5">
          <div>
            <Link
              to={`/events/${event.slug}`}
              className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)] mb-2"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Event
            </Link>
            <h1 className="font-editorial text-3xl sm:text-4xl text-[var(--sc-ink-primary)]">
              {event.title}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[var(--sc-ink-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[var(--sc-accent)]" />
                {event.venue.name}, {event.venue.city}
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono">
                <Calendar className="w-3.5 h-3.5" />
                {formatEventDate(showtime.startsAt)} • {formatShowTime(showtime.startsAt)}
              </span>
            </div>
          </div>

          <span className="text-[11px] font-mono uppercase tracking-wider px-3 py-1.5 bg-[var(--sc-bg-subtle)] border border-[var(--sc-border-hairline)] text-[var(--sc-ink-secondary)] self-start md:self-auto">
            Seat Map: UI Prototype Only
          </span>
        </div>

        {/* Explicit Prototype Floorplan Notice */}
        <div
          role="note"
          className="p-3.5 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] text-xs text-[var(--sc-ink-secondary)] flex items-start gap-2.5"
        >
          <Info className="w-4 h-4 text-[var(--sc-ink-primary)] shrink-0 mt-0.5" />
          <span>
            Event and showtime details are loaded from PostgreSQL. The seating floorplan below remains a Milestone 1 UI prototype — live <code className="font-mono">ShowSeat</code> availability and atomic seat holds will be connected in Milestone 3.
          </span>
        </div>

        {/* Max-Seat Limit Warning */}
        {limitWarning && (
          <div
            role="alert"
            className="p-3.5 border border-[var(--sc-accent)] bg-[var(--sc-accent-soft)] text-xs text-[var(--sc-ink-primary)] flex items-center gap-2.5"
          >
            <AlertCircle className="w-4 h-4 text-[var(--sc-accent)] shrink-0" />
            <span>
              Maximum <strong>{MAX_SEATS_PER_SELECTION} seats</strong> can be selected in a single reservation. Deselect a seat to choose another.
            </span>
          </div>
        )}

        {/* Main 70/30 Split */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-8 space-y-4">
            <SeatLegend />
            <SeatMapCanvas
              seatMap={seatMap}
              selectedSeatIds={selectedSeatIds}
              onToggleSeat={handleToggleSeat}
            />
          </div>

          <div className="lg:col-span-4">
            <BookingSummaryRail
              selectedSeats={selectedSeats}
              maxSeats={MAX_SEATS_PER_SELECTION}
              onRemoveSeat={handleRemoveSeat}
              onClearAll={handleClearAll}
              onPrototypeHoldClick={() => setPrototypeNoticeVisible(true)}
              prototypeNoticeVisible={prototypeNoticeVisible}
            />
          </div>
        </div>
      </div>
    </PageShell>
  );
}
