import { Accessibility } from 'lucide-react';

export function SeatLegend() {
  return (
    <div
      aria-label="Seat status legend"
      className="flex flex-wrap items-center gap-x-5 gap-y-2.5 text-xs text-[var(--sc-ink-secondary)] border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] px-4 py-3"
    >
      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="w-4 h-4 rounded-[3px] border-[1.5px] border-[var(--sc-seat-available-stroke)] bg-[var(--sc-seat-available-bg)] inline-block"
        />
        <span>Available</span>
      </div>

      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="w-4 h-4 rounded-[3px] bg-[var(--sc-seat-selected-bg)] border border-[var(--sc-seat-selected-bg)] inline-flex items-center justify-center text-white text-[10px] font-bold"
        >
          ✓
        </span>
        <span className="font-medium text-[var(--sc-ink-primary)]">Selected by You</span>
      </div>

      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="w-4 h-4 rounded-[3px] border border-[var(--sc-seat-held-stroke)] inline-block"
          style={{
            backgroundImage:
              'repeating-linear-gradient(45deg, #E8DFCA, #E8DFCA 3px, #D3C3A3 3px, #D3C3A3 6px)',
          }}
        />
        <span>Held by Others</span>
      </div>

      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="w-4 h-4 rounded-[3px] bg-[var(--sc-seat-booked-bg)] border border-[var(--sc-seat-booked-stroke)] inline-flex items-center justify-center text-[#5C5953] text-[10px]"
        >
          ×
        </span>
        <span>Booked</span>
      </div>

      <div className="flex items-center gap-2 sm:border-l sm:border-[var(--sc-border-hairline)] sm:pl-4">
        <span
          aria-hidden="true"
          className="w-4 h-4 rounded-full bg-[#EFF6FF] border border-[var(--sc-seat-accessible)] inline-flex items-center justify-center text-[var(--sc-seat-accessible)]"
        >
          <Accessibility className="w-2.5 h-2.5" />
        </span>
        <span>Accessible Seating (independent of status)</span>
      </div>
    </div>
  );
}
