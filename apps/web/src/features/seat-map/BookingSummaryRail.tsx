import { Accessibility, Armchair, CheckCircle2, Clock, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { formatINR } from '../../lib/format';
import type { HoldBookingDto } from '../../types/shows';
import { formatCountdown } from './seatMapUtils';
import type { SeatNode } from './types';

interface BookingSummaryRailProps {
  selectedSeats: SeatNode[];
  heldSeats: SeatNode[];
  maxSeats: number;
  isAuthenticated: boolean;
  isSubmittingHold: boolean;
  isHoldAmbiguous: boolean;
  activeHold: HoldBookingDto | null;
  remainingMs: number;
  onRemoveSeat: (seatId: string) => void;
  onClearAll: () => void;
  onHoldClick: () => void;
}

export function BookingSummaryRail({
  selectedSeats,
  heldSeats,
  maxSeats,
  isAuthenticated,
  isSubmittingHold,
  isHoldAmbiguous,
  activeHold,
  remainingMs,
  onRemoveSeat,
  onClearAll,
  onHoldClick,
}: BookingSummaryRailProps) {
  const displaySeats = activeHold ? heldSeats : selectedSeats;
  const totalMinor = activeHold
    ? activeHold.totalMinor
    : selectedSeats.reduce((sum, s) => sum + s.priceMinor, 0);

  const isLowTime = activeHold !== null && remainingMs <= 60_000;

  return (
    <aside
      aria-label="Booking summary"
      className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-6 lg:sticky lg:top-24"
    >
      <div className="flex items-center justify-between border-b border-[var(--sc-border-hairline)] pb-4">
        <div>
          <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
            {activeHold ? 'Active Reservation Hold' : 'Your Selection'}
          </p>
          <p className="font-editorial text-2xl text-[var(--sc-ink-primary)] mt-0.5">
            {activeHold
              ? `${activeHold.items.length} seat${activeHold.items.length === 1 ? '' : 's'} held`
              : `${selectedSeats.length} of ${maxSeats} seats`}
          </p>
        </div>

        {!activeHold && !isHoldAmbiguous && selectedSeats.length > 0 && (
          <button
            type="button"
            onClick={onClearAll}
            disabled={isSubmittingHold}
            className="text-xs font-mono text-[var(--sc-ink-secondary)] hover:text-[var(--sc-accent)] cursor-pointer disabled:opacity-50"
          >
            Clear all
          </button>
        )}
      </div>

      {/* Active Hold Countdown */}
      {activeHold && (
        <div
          role="status"
          aria-live="polite"
          className={`p-3.5 border flex items-center justify-between gap-3 ${
            isLowTime
              ? 'border-[var(--sc-accent)] bg-[var(--sc-accent)]/5'
              : 'border-[var(--sc-border-strong)] bg-[var(--sc-bg-subtle)]'
          }`}
        >
          <div className="flex items-center gap-2 text-xs text-[var(--sc-ink-primary)]">
            <Clock
              className={`w-4 h-4 shrink-0 ${
                isLowTime ? 'text-[var(--sc-accent)]' : 'text-[var(--sc-ink-primary)]'
              }`}
            />
            <span>Hold expires in</span>
          </div>
          <span
            className={`font-mono text-lg font-semibold tabular-nums ${
              isLowTime ? 'text-[var(--sc-accent)]' : 'text-[var(--sc-ink-primary)]'
            }`}
          >
            {formatCountdown(remainingMs)}
          </span>
        </div>
      )}

      {/* Empty State vs Seat List */}
      {displaySeats.length === 0 ? (
        <div className="py-8 px-4 border border-dashed border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)]/50 text-center space-y-2">
          <Armchair className="w-6 h-6 text-[var(--sc-ink-muted)] mx-auto" strokeWidth={1.5} />
          <p className="text-sm font-medium text-[var(--sc-ink-primary)]">
            No seats selected yet
          </p>
          <p className="text-xs text-[var(--sc-ink-secondary)] leading-relaxed">
            Click or press Enter on any available seat on the floorplan to add up to {maxSeats} seats.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-[var(--sc-border-hairline)] max-h-64 overflow-y-auto pr-1">
          {displaySeats.map((seat) => (
            <li key={seat.id} className="py-3 flex items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-semibold text-[var(--sc-ink-primary)]">
                    Row {seat.rowLabel} • Seat {seat.seatNumber}
                  </span>
                  {seat.isAccessible && (
                    <span
                      title="Accessible seating"
                      className="text-[var(--sc-seat-accessible)]"
                    >
                      <Accessibility className="w-3.5 h-3.5" />
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--sc-ink-secondary)]">{seat.sectionName}</p>
              </div>

              <div className="flex items-center gap-3">
                <span className="font-mono text-sm text-[var(--sc-ink-primary)] tabular-nums">
                  {formatINR(seat.priceMinor)}
                </span>
                {!activeHold && !isHoldAmbiguous && (
                  <button
                    type="button"
                    onClick={() => onRemoveSeat(seat.id)}
                    disabled={isSubmittingHold}
                    aria-label={`Remove Row ${seat.rowLabel} Seat ${seat.seatNumber}`}
                    className="p-1 text-[var(--sc-ink-muted)] hover:text-[var(--sc-accent)] cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Total & Action */}
      <div className="border-t border-[var(--sc-border-hairline)] pt-5 space-y-4">
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-[var(--sc-ink-secondary)]">Total (INR)</span>
          <span className="font-mono text-2xl font-semibold text-[var(--sc-ink-primary)] tabular-nums">
            {formatINR(totalMinor)}
          </span>
        </div>

        {activeHold ? (
          <div className="space-y-3">
            <div className="p-3.5 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] text-xs text-[var(--sc-ink-secondary)] space-y-1">
              <p className="font-semibold text-[var(--sc-ink-primary)] inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-[var(--sc-accent)]" />
                Seats held in PostgreSQL
              </p>
              <p className="leading-relaxed">
                Complete payment before the countdown expires to confirm your booking.
              </p>
            </div>
            <Link to={`/bookings/${activeHold.id}/checkout`} className="block">
              <Button variant="accent" size="lg" className="w-full">
                Proceed to Payment
              </Button>
            </Link>
          </div>
        ) : (
          <Button
            variant="accent"
            size="lg"
            disabled={selectedSeats.length === 0 || isSubmittingHold}
            onClick={onHoldClick}
            className="w-full"
          >
            {isSubmittingHold
              ? 'Holding seats…'
              : !isAuthenticated
                ? 'Sign in to Hold Seats'
                : isHoldAmbiguous
                  ? 'Retry Hold'
                  : 'Continue & Hold Seats'}
          </Button>
        )}
      </div>
    </aside>
  );
}
