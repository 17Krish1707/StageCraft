import { useRef, useState, type KeyboardEvent } from 'react';
import { Accessibility, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import type { SeatNode, ShowSeatMapData } from './types';
import { formatINR } from '../../lib/format';

interface SeatMapCanvasProps {
  seatMap: ShowSeatMapData;
  selectedSeatIds: string[];
  heldByMeSeatIds?: string[];
  onToggleSeat: (seat: SeatNode) => void;
}

type ArrowDirection = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

const MIN_ZOOM = 0.85;
const MAX_ZOOM = 1.75;
const ZOOM_STEP = 0.2;

function findNextSeat(
  seats: SeatNode[],
  current: SeatNode,
  direction: ArrowDirection,
): SeatNode | null {
  if (direction === 'ArrowLeft' || direction === 'ArrowRight') {
    const sameRowCandidates = seats.filter((s) => {
      if (s.id === current.id || Math.abs(s.y - current.y) >= 10) return false;
      return direction === 'ArrowRight' ? s.x > current.x : s.x < current.x;
    });
    if (sameRowCandidates.length === 0) return null;
    sameRowCandidates.sort((a, b) => Math.abs(a.x - current.x) - Math.abs(b.x - current.x));
    return sameRowCandidates[0];
  }

  const verticalCandidates = seats.filter((s) =>
    direction === 'ArrowDown' ? s.y > current.y + 5 : s.y < current.y - 5,
  );
  if (verticalCandidates.length === 0) return null;

  const nearestRowDist = Math.min(
    ...verticalCandidates.map((s) => Math.abs(s.y - current.y)),
  );
  const nearestRowSeats = verticalCandidates.filter(
    (s) => Math.abs(Math.abs(s.y - current.y) - nearestRowDist) < 10,
  );
  nearestRowSeats.sort((a, b) => Math.abs(a.x - current.x) - Math.abs(b.x - current.x));
  return nearestRowSeats[0] ?? null;
}

export function SeatMapCanvas({
  seatMap,
  selectedSeatIds,
  heldByMeSeatIds = [],
  onToggleSeat,
}: SeatMapCanvasProps) {
  const [zoom, setZoom] = useState(1);
  const [inspectedSeat, setInspectedSeat] = useState<SeatNode | null>(null);
  const [focusedSeatId, setFocusedSeatId] = useState<string | null>(
    () => seatMap.seats[0]?.id ?? null,
  );
  const seatRefs = useRef<Record<string, SVGGElement | null>>({});

  const activeFocusId =
    focusedSeatId && seatMap.seats.some((s) => s.id === focusedSeatId)
      ? focusedSeatId
      : (seatMap.seats[0]?.id ?? null);

  const handleZoomIn = () => setZoom((z) => Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2))));
  const handleZoomOut = () => setZoom((z) => Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2))));
  const handleReset = () => setZoom(1);

  const handleSeatKeyDown = (e: KeyboardEvent<SVGGElement>, seat: SeatNode) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (seat.status === 'AVAILABLE') {
        onToggleSeat(seat);
      }
      return;
    }

    if (
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight' ||
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown'
    ) {
      e.preventDefault();
      const nextSeat = findNextSeat(seatMap.seats, seat, e.key);
      if (nextSeat) {
        setFocusedSeatId(nextSeat.id);
        setInspectedSeat(nextSeat);
        seatRefs.current[nextSeat.id]?.focus();
      }
    }
  };

  // Group unique row labels per section+row with their Y positions for architectural row markers
  const rowMarkers = Array.from(
    seatMap.seats.reduce((map, seat) => {
      const key = `${seat.sectionName}-${seat.rowLabel}-${seat.y}`;
      if (!map.has(key)) {
        map.set(key, { rowLabel: seat.rowLabel, y: seat.y });
      }
      return map;
    }, new Map<string, { rowLabel: string; y: number }>()),
  ).map(([, value]) => value);

  const stageCenterX = seatMap.viewBoxWidth / 2;
  const leftLabelX = Math.max(18, seatMap.minSeatX - 38);
  const rightLabelX = Math.min(seatMap.viewBoxWidth - 18, seatMap.maxSeatX + 38);

  return (
    <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] flex flex-col">
      {/* Canvas Toolbar: Inspector + Zoom Controls */}
      <div className="px-4 py-3 border-b border-[var(--sc-border-hairline)] flex flex-wrap items-center justify-between gap-3 bg-[var(--sc-bg-canvas)]/60">
        <div className="text-xs min-h-[20px] flex items-center gap-2" aria-live="polite">
          {inspectedSeat ? (
            <>
              <span className="font-mono font-semibold text-[var(--sc-ink-primary)]">
                {inspectedSeat.sectionName} • Row {inspectedSeat.rowLabel} • Seat{' '}
                {inspectedSeat.seatNumber}
              </span>
              <span className="text-[var(--sc-ink-muted)]">|</span>
              <span className="font-mono tabular-nums text-[var(--sc-ink-primary)]">
                {formatINR(inspectedSeat.priceMinor)}
              </span>
              <span className="text-[var(--sc-ink-muted)]">|</span>
              <span className="uppercase tracking-wider font-mono text-[10px] text-[var(--sc-ink-secondary)]">
                {selectedSeatIds.includes(inspectedSeat.id)
                  ? 'Selected by you'
                  : heldByMeSeatIds.includes(inspectedSeat.id)
                    ? 'Held by you'
                    : inspectedSeat.status === 'HELD'
                      ? 'Held'
                      : inspectedSeat.status}
              </span>
              {inspectedSeat.isAccessible && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--sc-seat-accessible)] font-medium">
                  <Accessibility className="w-3.5 h-3.5" /> Accessible
                </span>
              )}
            </>
          ) : (
            <span className="text-[var(--sc-ink-secondary)]">
              Hover or focus any seat to inspect section, row, and INR fare.
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleZoomOut}
            disabled={zoom <= MIN_ZOOM}
            aria-label="Zoom out seat map"
            className="p-1.5 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] rounded-[var(--sc-radius-xs)] text-[var(--sc-ink-primary)] hover:border-[var(--sc-border-strong)] disabled:opacity-40 cursor-pointer"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="font-mono text-[11px] w-12 text-center text-[var(--sc-ink-secondary)] tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={handleZoomIn}
            disabled={zoom >= MAX_ZOOM}
            aria-label="Zoom in seat map"
            className="p-1.5 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] rounded-[var(--sc-radius-xs)] text-[var(--sc-ink-primary)] hover:border-[var(--sc-border-strong)] disabled:opacity-40 cursor-pointer"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleReset}
            aria-label="Reset zoom"
            className="p-1.5 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] rounded-[var(--sc-radius-xs)] text-[var(--sc-ink-secondary)] hover:text-[var(--sc-ink-primary)] hover:border-[var(--sc-border-strong)] cursor-pointer ml-1"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Architectural SVG Viewport */}
      <div className="overflow-x-auto p-3 sm:p-6 bg-[#FCFBF9]">
        <div
          style={{
            width: `${zoom * 100}%`,
            minWidth: zoom > 1 ? '580px' : '100%',
            transition: 'width 180ms ease-out',
          }}
          className="mx-auto"
        >
          <svg
            viewBox={`0 0 ${seatMap.viewBoxWidth} ${seatMap.viewBoxHeight}`}
            role="group"
            aria-label="Interactive architectural seating map. Use arrow keys to move between seats and Enter or Space to select available seats."
            className="w-full h-auto select-none block"
          >
            <defs>
              {/* Diagonal Hatch Pattern for HELD_BY_OTHERS */}
              <pattern
                id="held-hatch"
                width="6"
                height="6"
                patternTransform="rotate(45 0 0)"
                patternUnits="userSpaceOnUse"
              >
                <rect width="6" height="6" fill="#E8DFCA" />
                <line x1="0" y1="0" x2="0" y2="6" stroke="#C5B48E" strokeWidth="2" />
              </pattern>
            </defs>

            {/* Stage Orientation Banner */}
            <path
              d={`M ${Math.max(40, stageCenterX - 220)} 52 Q ${stageCenterX} 18 ${Math.min(seatMap.viewBoxWidth - 40, stageCenterX + 220)} 52`}
              fill="none"
              stroke="#141413"
              strokeWidth="2"
            />
            <rect
              x={stageCenterX - 150}
              y="28"
              width="300"
              height="28"
              rx="2"
              fill="#141413"
            />
            <text
              x={stageCenterX}
              y="46"
              textAnchor="middle"
              fill="#FAF8F5"
              fontSize="11"
              fontFamily="JetBrains Mono, monospace"
              letterSpacing="2.4"
            >
              {seatMap.stageLabel}
            </text>

            {/* Dynamic Section Labels from PostgreSQL */}
            {seatMap.sections.map((section) => {
              const priceLabel =
                section.minPriceMinor === section.maxPriceMinor
                  ? formatINR(section.minPriceMinor)
                  : `${formatINR(section.minPriceMinor)} – ${formatINR(section.maxPriceMinor)}`;
              return (
                <text
                  key={section.name}
                  x={stageCenterX}
                  y={Math.max(76, section.minY - 26)}
                  textAnchor="middle"
                  fill="#5C5953"
                  fontSize="10"
                  fontFamily="JetBrains Mono, monospace"
                  letterSpacing="1.4"
                >
                  {section.name.toUpperCase()} • {priceLabel}
                </text>
              );
            })}

            {/* Row Labels (Left & Right) */}
            {rowMarkers.map(({ rowLabel, y }, idx) => (
              <g key={`${rowLabel}-${y}-${idx}`}>
                <text
                  x={leftLabelX}
                  y={y + 4}
                  textAnchor="middle"
                  fill="#8A857C"
                  fontSize="11"
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight="600"
                >
                  {rowLabel}
                </text>
                <text
                  x={rightLabelX}
                  y={y + 4}
                  textAnchor="middle"
                  fill="#8A857C"
                  fontSize="11"
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight="600"
                >
                  {rowLabel}
                </text>
              </g>
            ))}

            {/* Seat Nodes */}
            {seatMap.seats.map((seat) => {
              const isSelected = selectedSeatIds.includes(seat.id);
              const isHeldByMe = heldByMeSeatIds.includes(seat.id);
              const isInteractive = seat.status === 'AVAILABLE' && !isHeldByMe;

              let fill = '#FFFFFF';
              let stroke = '#141413';
              let strokeWidth = 1.5;

              if (isSelected || isHeldByMe) {
                fill = '#D9381E';
                stroke = '#D9381E';
              } else if (seat.status === 'HELD') {
                fill = 'url(#held-hatch)';
                stroke = '#9C8A66';
                strokeWidth = 1.25;
              } else if (seat.status === 'BOOKED') {
                fill = '#C7C2B8';
                stroke = '#8A857C';
                strokeWidth = 1.25;
              }

              const statusText = isSelected
                ? 'Selected by you'
                : isHeldByMe
                  ? 'Held by you'
                  : seat.status === 'AVAILABLE'
                    ? 'Available'
                    : seat.status === 'HELD'
                      ? 'Held'
                      : 'Booked';

              const ariaLabel = `${seat.sectionName}, Row ${seat.rowLabel}, Seat ${seat.seatNumber}, ${formatINR(seat.priceMinor)}, ${statusText}${seat.isAccessible ? ', Accessible seating' : ''}`;

              return (
                <g
                  key={seat.id}
                  ref={(el) => {
                    seatRefs.current[seat.id] = el;
                  }}
                  transform={`translate(${seat.x}, ${seat.y})`}
                  role="button"
                  tabIndex={seat.id === activeFocusId ? 0 : -1}
                  aria-label={ariaLabel}
                  aria-pressed={isSelected || isHeldByMe}
                  aria-disabled={!isInteractive}
                  onClick={() => {
                    setFocusedSeatId(seat.id);
                    if (isInteractive) onToggleSeat(seat);
                  }}
                  onKeyDown={(e) => handleSeatKeyDown(e, seat)}
                  onMouseEnter={() => setInspectedSeat(seat)}
                  onFocus={() => {
                    setFocusedSeatId(seat.id);
                    setInspectedSeat(seat);
                  }}
                  className={isInteractive ? 'cursor-pointer' : 'cursor-not-allowed'}
                >
                  <rect
                    x="-13"
                    y="-13"
                    width="26"
                    height="26"
                    rx="4"
                    fill={fill}
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                  />

                  {/* Seat Number or Status Glyph */}
                  {isSelected || isHeldByMe ? (
                    <text
                      x="0"
                      y="4"
                      textAnchor="middle"
                      fill="#FFFFFF"
                      fontSize="11"
                      fontFamily="JetBrains Mono, monospace"
                      fontWeight="700"
                    >
                      ✓
                    </text>
                  ) : seat.status === 'BOOKED' ? (
                    <text
                      x="0"
                      y="4"
                      textAnchor="middle"
                      fill="#5C5953"
                      fontSize="11"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      ×
                    </text>
                  ) : (
                    <text
                      x="0"
                      y="3.5"
                      textAnchor="middle"
                      fill={seat.status === 'HELD' ? '#5C5953' : '#141413'}
                      fontSize="9"
                      fontFamily="JetBrains Mono, monospace"
                      fontWeight="500"
                    >
                      {seat.seatNumber}
                    </text>
                  )}

                  {/* Independent Accessible Marker */}
                  {seat.isAccessible && (
                    <g transform="translate(10, -10)">
                      <circle r="5.5" fill="#EFF6FF" stroke="#1D4ED8" strokeWidth="1.2" />
                      <text
                        x="0"
                        y="2.5"
                        textAnchor="middle"
                        fill="#1D4ED8"
                        fontSize="7"
                        fontFamily="Plus Jakarta Sans, sans-serif"
                        fontWeight="700"
                      >
                        A
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}
