import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Calendar, MapPin } from 'lucide-react';
import { PageShell } from '../../components/layout/PageShell';
import { Button } from '../../components/ui/Button';
import { findEventBySlug, findShowtimeById } from '../../data/mockEvents';
import { getMockSeatMap } from '../../data/mockSeatLayout';
import type { SeatNode } from '../../data/types';
import { formatEventDate, formatShowTime } from '../../lib/format';
import { BookingSummaryRail } from './BookingSummaryRail';
import { SeatLegend } from './SeatLegend';
import { SeatMapCanvas } from './SeatMapCanvas';

const MAX_SEATS_PER_SELECTION = 6;

export function SeatMapPage() {
  const { slug, showId } = useParams<{ slug: string; showId: string }>();
  const event = slug ? findEventBySlug(slug) : undefined;
  const showtime = event && showId ? findShowtimeById(event, showId) : undefined;

  const seatMap = useMemo(
    () => (showtime ? getMockSeatMap(showtime.id) : null),
    [showtime],
  );

  const [selectedSeatIds, setSelectedSeatIds] = useState<string[]>([]);
  const [limitWarning, setLimitWarning] = useState(false);
  const [prototypeNoticeVisible, setPrototypeNoticeVisible] = useState(false);

  if (!event || !showtime || !seatMap) {
    return (
      <PageShell>
        <div className="max-w-3xl mx-auto px-4 py-20 text-center">
          <h1 className="font-editorial text-4xl">Showtime not found</h1>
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
            Milestone 1 UI Prototype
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
