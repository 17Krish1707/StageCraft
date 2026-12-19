import { Accessibility, Armchair, Info, Trash2 } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import type { SeatNode } from '../../data/types';
import { formatINR } from '../../lib/format';

interface BookingSummaryRailProps {
  selectedSeats: SeatNode[];
  maxSeats: number;
  onRemoveSeat: (seatId: string) => void;
  onClearAll: () => void;
  onPrototypeHoldClick: () => void;
  prototypeNoticeVisible: boolean;
}

export function BookingSummaryRail({
  selectedSeats,
  maxSeats,
  onRemoveSeat,
  onClearAll,
  onPrototypeHoldClick,
  prototypeNoticeVisible,
}: BookingSummaryRailProps) {
  const totalMinor = selectedSeats.reduce((sum, s) => sum + s.priceMinor, 0);

  return (
    <aside
      aria-label="Booking summary"
      className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-6 lg:sticky lg:top-24"
    >
      <div className="flex items-center justify-between border-b border-[var(--sc-border-hairline)] pb-4">
        <div>
          <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
            Your Selection
          </p>
          <p className="font-editorial text-2xl text-[var(--sc-ink-primary)] mt-0.5">
            {selectedSeats.length} of {maxSeats} seats
          </p>
        </div>

        {selectedSeats.length > 0 && (
          <button
            type="button"
            onClick={onClearAll}
            className="text-xs font-mono text-[var(--sc-ink-secondary)] hover:text-[var(--sc-accent)] cursor-pointer"
          >
            Clear all
          </button>
        )}
      </div>

      {/* Empty State vs Selected Seats List */}
      {selectedSeats.length === 0 ? (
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
          {selectedSeats.map((seat) => (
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
                <button
                  type="button"
                  onClick={() => onRemoveSeat(seat.id)}
                  aria-label={`Remove Row ${seat.rowLabel} Seat ${seat.seatNumber}`}
                  className="p-1 text-[var(--sc-ink-muted)] hover:text-[var(--sc-accent)] cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Total & Prototype CTA */}
      <div className="border-t border-[var(--sc-border-hairline)] pt-5 space-y-4">
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-[var(--sc-ink-secondary)]">Total (INR)</span>
          <span className="font-mono text-2xl font-semibold text-[var(--sc-ink-primary)] tabular-nums">
            {formatINR(totalMinor)}
          </span>
        </div>

        <Button
          variant="accent"
          size="lg"
          disabled={selectedSeats.length === 0}
          onClick={onPrototypeHoldClick}
          className="w-full"
        >
          Hold Seats (Prototype — Backend Pending)
        </Button>

        {prototypeNoticeVisible && (
          <div
            role="status"
            className="p-3.5 border border-[var(--sc-border-strong)] bg-[var(--sc-bg-subtle)] text-xs text-[var(--sc-ink-primary)] flex items-start gap-2.5"
          >
            <Info className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">UI Prototype Only</p>
              <p className="text-[var(--sc-ink-secondary)] leading-relaxed">
                Real seat holds, PostgreSQL row-level locking (<code className="font-mono">FOR UPDATE</code>), and Socket.IO updates will be wired in Milestones 3–5.
              </p>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
