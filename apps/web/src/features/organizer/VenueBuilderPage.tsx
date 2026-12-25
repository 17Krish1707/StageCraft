import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { ApiClientError, isAbortError } from '../../lib/api';
import type {
  OrganizerVenueDetailDto,
  OrganizerVenueSeatDto,
  VenueSeatSectionInput,
} from '../../types/organizer';
import { fetchOrganizerVenueDetailApi, generateVenueSeatsApi } from './organizerApi';
import { OrganizerLayout } from './OrganizerLayout';
import {
  buildVenueSeatPreview,
  computeSvgBounds,
  parseAccessibleSeatRefs,
  parseRowLabels,
  validateSeatSections,
} from './organizerUtils';

interface SectionDraft {
  id: string;
  name: string;
  rowsText: string;
  seatsPerRow: string;
  aisleAfterSeat: string;
  accessibleText: string;
}

function createDraftSection(index: number): SectionDraft {
  return {
    id: `sec-${Date.now()}-${index}`,
    name: index === 0 ? 'Orchestra' : `Section ${index + 1}`,
    rowsText: index === 0 ? 'A, B, C' : 'D, E',
    seatsPerRow: '10',
    aisleAfterSeat: '5',
    accessibleText: index === 0 ? 'A-1, A-10' : '',
  };
}

function VenueBlueprintSvg({ seats }: { seats: OrganizerVenueSeatDto[] }) {
  const { width, height } = useMemo(() => computeSvgBounds(seats), [seats]);
  const sectionLabels = useMemo(() => {
    const map = new Map<string, number>();
    for (const seat of seats) {
      const existing = map.get(seat.section);
      if (existing === undefined || seat.y < existing) {
        map.set(seat.section, seat.y);
      }
    }
    return Array.from(map.entries());
  }, [seats]);

  return (
    <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)] overflow-x-auto p-4">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full min-w-[540px] h-auto block"
        role="img"
        aria-label={`Seating blueprint with ${seats.length} seats`}
      >
        {/* Stage indicator */}
        <rect
          x={width * 0.2}
          y={24}
          width={width * 0.6}
          height={28}
          fill="#141413"
          rx={2}
        />
        <text
          x={width / 2}
          y={42}
          textAnchor="middle"
          fill="#faf8f5"
          fontSize="11"
          fontFamily="JetBrains Mono, monospace"
          letterSpacing="0.2em"
        >
          STAGE
        </text>

        {sectionLabels.map(([sectionName, minY]) => (
          <text
            key={sectionName}
            x={24}
            y={minY - 22}
            fill="#5c5953"
            fontSize="10"
            fontFamily="JetBrains Mono, monospace"
          >
            {sectionName.toUpperCase()}
          </text>
        ))}

        {seats.map((seat) => (
          <g key={seat.id}>
            <title>
              {seat.section} • Row {seat.rowLabel} • Seat {seat.seatNumber}
              {seat.isAccessible ? ' (Accessible)' : ''}
            </title>
            <rect
              x={seat.x - 13}
              y={seat.y - 13}
              width={26}
              height={26}
              rx={3}
              fill={seat.isAccessible ? '#eff6ff' : '#ffffff'}
              stroke={seat.isAccessible ? '#1d4ed8' : '#141413'}
              strokeWidth={seat.isAccessible ? 2 : 1.25}
            />
            <text
              x={seat.x}
              y={seat.y + 3.5}
              textAnchor="middle"
              fill={seat.isAccessible ? '#1d4ed8' : '#141413'}
              fontSize="9"
              fontFamily="JetBrains Mono, monospace"
            >
              {seat.rowLabel}
              {seat.seatNumber}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export function VenueBuilderPage() {
  const { id: venueId } = useParams<{ id: string }>();

  const [venue, setVenue] = useState<OrganizerVenueDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [sections, setSections] = useState<SectionDraft[]>(() => [createDraftSection(0)]);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!venueId) {
      setErrorMessage('Invalid venue ID.');
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setErrorMessage(null);

    fetchOrganizerVenueDetailApi(venueId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setVenue(res.venue);
      })
      .catch((err: unknown) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setErrorMessage(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load venue details right now.',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [venueId, reloadKey]);

  const parsedBuilderResult = useMemo(() => {
    const built: VenueSeatSectionInput[] = [];
    for (const draft of sections) {
      const name = draft.name.trim();
      const rows = parseRowLabels(draft.rowsText);
      const seatsPerRow = Number.parseInt(draft.seatsPerRow, 10);
      if (!name || rows.length === 0 || Number.isNaN(seatsPerRow) || seatsPerRow < 1 || seatsPerRow > 100) {
        return { ok: false as const, error: 'Each section needs a name, at least 1 row label, and seatsPerRow (1–100).' };
      }

      const aisleTrimmed = draft.aisleAfterSeat.trim();
      let aisleAfterSeat: number | undefined;
      if (aisleTrimmed.length > 0) {
        aisleAfterSeat = Number.parseInt(aisleTrimmed, 10);
        if (Number.isNaN(aisleAfterSeat) || aisleAfterSeat < 1 || aisleAfterSeat >= seatsPerRow) {
          return {
            ok: false as const,
            error: `aisleAfterSeat in "${name}" must be between 1 and ${seatsPerRow - 1}.`,
          };
        }
      }

      const accParsed = parseAccessibleSeatRefs(draft.accessibleText);
      if (!accParsed.ok) {
        return accParsed;
      }

      built.push({
        name,
        rows,
        seatsPerRow,
        ...(aisleAfterSeat !== undefined ? { aisleAfterSeat } : {}),
        accessibleSeats: accParsed.refs,
      });
    }
    const layoutError = validateSeatSections(built);
    if (layoutError) {
      return { ok: false as const, error: layoutError };
    }
    return { ok: true as const, sections: built };
  }, [sections]);

  const previewSeats = useMemo(
    () => (parsedBuilderResult.ok ? buildVenueSeatPreview(parsedBuilderResult.sections) : []),
    [parsedBuilderResult],
  );

  const sectionSummary = useMemo(() => {
    if (!venue) return [];
    const map = new Map<string, { count: number; accessible: number }>();
    for (const seat of venue.seats) {
      const entry = map.get(seat.section) ?? { count: 0, accessible: 0 };
      entry.count += 1;
      if (seat.isAccessible) entry.accessible += 1;
      map.set(seat.section, entry);
    }
    return Array.from(map.entries()).map(([name, stats]) => ({ name, ...stats }));
  }, [venue]);

  const updateSection = (id: string, patch: Partial<SectionDraft>) => {
    setSections((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const handleGenerateSeats = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!venueId || submitting) return;

    setFormError(null);
    setSuccessMessage(null);

    if (!parsedBuilderResult.ok) {
      setFormError(parsedBuilderResult.error);
      return;
    }

    setSubmitting(true);
    try {
      const summary = await generateVenueSeatsApi(venueId, {
        sections: parsedBuilderResult.sections,
      });
      setSuccessMessage(`Generated ${summary.createdCount} physical seats for this venue.`);
      setReloadKey((k) => k + 1);
    } catch (err: unknown) {
      setFormError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to generate venue seats right now.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <OrganizerLayout
      eyebrow="Venue Builder"
      title={venue?.name ?? 'Venue Seating Layout'}
      subtitle={venue ? `${venue.city} • ${venue.address}` : 'Inspect or generate physical seating for this venue.'}
      actions={
        <Link to="/organizer/venues">
          <Button variant="secondary" size="sm">
            <ArrowLeft className="w-3.5 h-3.5" /> All Venues
          </Button>
        </Link>
      }
    >
      {loading ? (
        <div className="h-72 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] animate-pulse" />
      ) : errorMessage || !venue ? (
        <div
          role="alert"
          className="border border-[var(--sc-accent)] bg-[var(--sc-bg-paper)] p-10 text-center max-w-xl mx-auto space-y-4"
        >
          <AlertCircle className="w-7 h-7 text-[var(--sc-accent)] mx-auto" />
          <p className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
            Could not load venue
          </p>
          <p className="text-sm text-[var(--sc-ink-secondary)]">
            {errorMessage ?? 'Venue not found.'}
          </p>
          <Button variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
            <RefreshCw className="w-4 h-4" /> Retry
          </Button>
        </div>
      ) : (
        <div className="space-y-8">
          {successMessage && (
            <div
              role="status"
              className="border border-[var(--sc-border-strong)] bg-[var(--sc-bg-subtle)] px-4 py-3 text-sm text-[var(--sc-ink-primary)]"
            >
              {successMessage}
            </div>
          )}

          {/* Venue Stats */}
          <div className="grid grid-cols-2 sm:grid-cols-3 border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] divide-x divide-[var(--sc-border-hairline)]">
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                Physical Seats
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">{venue.seatCount}</p>
            </div>
            <div className="p-5 space-y-1">
              <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                Hosted Events
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">{venue.eventCount}</p>
            </div>
            <div className="p-5 space-y-1 col-span-2 sm:col-span-1 border-t sm:border-t-0 border-[var(--sc-border-hairline)]">
              <p className="text-[10px] font-mono uppercase tracking-[0.16em] text-[var(--sc-ink-muted)]">
                Accessible Seats
              </p>
              <p className="font-mono text-2xl font-semibold tabular-nums">
                {venue.seats.filter((s) => s.isAccessible).length}
              </p>
            </div>
          </div>

          {venue.seatCount > 0 ? (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-editorial text-2xl sm:text-3xl text-[var(--sc-ink-primary)]">
                  Seating Blueprint
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  {sectionSummary.map((sec) => (
                    <Badge key={sec.name} tone="outline">
                      {sec.name}: {sec.count} ({sec.accessible} accessible)
                    </Badge>
                  ))}
                </div>
              </div>

              <VenueBlueprintSvg seats={venue.seats} />

              <p className="text-xs font-mono text-[var(--sc-ink-muted)]">
                Blue outlined seats indicate accessible seating. Editing or deleting existing seat layouts is not supported in this version.
              </p>
            </div>
          ) : (
            <form
              onSubmit={(e) => void handleGenerateSeats(e)}
              noValidate
              className="space-y-6"
            >
              <div className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-paper)] p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--sc-border-hairline)] pb-4">
                  <div>
                    <h2 className="font-editorial text-2xl text-[var(--sc-ink-primary)]">
                      Parametric Seat Grid Generator
                    </h2>
                    <p className="text-xs text-[var(--sc-ink-secondary)] mt-1">
                      Define sections, row labels, seats per row, optional aisles, and accessible seats.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setSections((prev) => [...prev, createDraftSection(prev.length)])}
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Section
                  </Button>
                </div>

                {formError && (
                  <div
                    role="alert"
                    className="border border-[var(--sc-accent)] bg-[var(--sc-accent-soft)] px-3.5 py-2.5 text-sm text-[var(--sc-ink-primary)] flex items-start gap-2"
                  >
                    <AlertCircle className="w-4 h-4 text-[var(--sc-accent)] shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}

                <div className="space-y-4">
                  {sections.map((section, idx) => (
                    <div
                      key={section.id}
                      className="border border-[var(--sc-border-hairline)] bg-[var(--sc-bg-canvas)]/60 p-4 space-y-4"
                    >
                      <div className="flex items-center justify-between">
                        <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                          Section {idx + 1}
                        </p>
                        {sections.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setSections((prev) => prev.filter((s) => s.id !== section.id))}
                            className="inline-flex items-center gap-1 text-xs font-mono text-[var(--sc-ink-muted)] hover:text-[var(--sc-accent)] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Remove
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        <div className="space-y-1">
                          <label
                            htmlFor={`sec-name-${section.id}`}
                            className="block text-[10px] font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                          >
                            Section Name
                          </label>
                          <input
                            id={`sec-name-${section.id}`}
                            type="text"
                            value={section.name}
                            onChange={(e) => updateSection(section.id, { name: e.target.value })}
                            className="w-full px-3 py-2 text-sm bg-[var(--sc-bg-paper)] border border-[var(--sc-border-hairline)]"
                          />
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor={`sec-rows-${section.id}`}
                            className="block text-[10px] font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                          >
                            Rows (comma-separated)
                          </label>
                          <input
                            id={`sec-rows-${section.id}`}
                            type="text"
                            value={section.rowsText}
                            onChange={(e) => updateSection(section.id, { rowsText: e.target.value })}
                            placeholder="A, B, C"
                            className="w-full px-3 py-2 text-sm font-mono bg-[var(--sc-bg-paper)] border border-[var(--sc-border-hairline)]"
                          />
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor={`sec-spr-${section.id}`}
                            className="block text-[10px] font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                          >
                            Seats per Row
                          </label>
                          <input
                            id={`sec-spr-${section.id}`}
                            type="number"
                            min={1}
                            max={100}
                            value={section.seatsPerRow}
                            onChange={(e) => updateSection(section.id, { seatsPerRow: e.target.value })}
                            className="w-full px-3 py-2 text-sm font-mono bg-[var(--sc-bg-paper)] border border-[var(--sc-border-hairline)]"
                          />
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor={`sec-aisle-${section.id}`}
                            className="block text-[10px] font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                          >
                            Aisle After Seat (opt.)
                          </label>
                          <input
                            id={`sec-aisle-${section.id}`}
                            type="number"
                            min={1}
                            max={99}
                            value={section.aisleAfterSeat}
                            onChange={(e) => updateSection(section.id, { aisleAfterSeat: e.target.value })}
                            placeholder="None"
                            className="w-full px-3 py-2 text-sm font-mono bg-[var(--sc-bg-paper)] border border-[var(--sc-border-hairline)]"
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor={`sec-acc-${section.id}`}
                          className="block text-[10px] font-mono uppercase tracking-wider text-[var(--sc-ink-secondary)]"
                        >
                          Accessible Seats (optional, ROW-NUMBER e.g. A-1, A-10)
                        </label>
                        <input
                          id={`sec-acc-${section.id}`}
                          type="text"
                          value={section.accessibleText}
                          onChange={(e) => updateSection(section.id, { accessibleText: e.target.value })}
                          placeholder="A-1, A-10"
                          className="w-full px-3 py-2 text-sm font-mono bg-[var(--sc-bg-paper)] border border-[var(--sc-border-hairline)]"
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-[var(--sc-border-hairline)]">
                  <p className="text-xs font-mono text-[var(--sc-ink-secondary)]">
                    {parsedBuilderResult.ok
                      ? `Previewing ${previewSeats.length} physical seats`
                      : parsedBuilderResult.error}
                  </p>
                  <Button
                    type="submit"
                    variant="accent"
                    disabled={submitting || !parsedBuilderResult.ok || previewSeats.length === 0}
                  >
                    {submitting ? 'Generating Seats…' : 'Generate Seat Layout'}
                  </Button>
                </div>
              </div>

              {previewSeats.length > 0 && (
                <div className="space-y-2">
                  <p className="text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--sc-ink-muted)]">
                    Live Blueprint Preview
                  </p>
                  <VenueBlueprintSvg seats={previewSeats} />
                </div>
              )}
            </form>
          )}
        </div>
      )}
    </OrganizerLayout>
  );
}
