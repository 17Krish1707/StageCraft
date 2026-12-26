import type { RealtimeConnectionStatus } from '../../lib/realtimeClient';
import type { UserRole } from '../../types/auth';
import type {
  AccessibleSeatRef,
  OrganizerVenueSeatDto,
  ShowtimeMonitorResponseDto,
  VenueSeatSectionInput,
} from '../../types/organizer';

export function isOrganizerRole(role: UserRole | null | undefined): boolean {
  return role === 'ORGANIZER' || role === 'ADMIN';
}

export function formatPercent(value: number): string {
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}

/**
 * Computes a clean INR minor-unit axis ceiling for revenue bar charts so
 * single-day values have balanced headroom instead of spanning 100% width.
 */
export function computeRevenueAxisMax(maxMinor: number, isSingleDay: boolean): number {
  const safeMax = Math.max(0, maxMinor);
  if (safeMax === 0) {
    return 100_000; // ₹1,000 default empty scale
  }
  const targetRupees = (safeMax / 100) * (isSingleDay ? 1.5 : 1.15);
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, targetRupees)));
  const normalized = targetRupees / magnitude;
  let niceFactor: number;
  if (normalized <= 1) niceFactor = 1;
  else if (normalized <= 2) niceFactor = 2;
  else if (normalized <= 2.5) niceFactor = 2.5;
  else if (normalized <= 5) niceFactor = 5;
  else niceFactor = 10;
  return Math.max(100, Math.round(niceFactor * magnitude * 100));
}

export function parseRowLabels(raw: string): string[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

export function parseAccessibleSeatRefs(
  raw: string,
): { ok: true; refs: AccessibleSeatRef[] } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, refs: [] };
  }

  const refs: AccessibleSeatRef[] = [];
  const seen = new Set<string>();

  for (const token of trimmed.split(',')) {
    const part = token.trim();
    if (!part) continue;
    const match = /^([A-Za-z0-9]+)-(\d+)$/.exec(part);
    if (!match) {
      return {
        ok: false,
        error: `Invalid accessible seat "${part}". Use ROW-NUMBER format, e.g. A-1, A-2.`,
      };
    }
    const rowLabel = match[1];
    const seatNumber = Number.parseInt(match[2], 10);
    if (!Number.isInteger(seatNumber) || seatNumber < 1 || seatNumber > 100) {
      return {
        ok: false,
        error: `Seat number in "${part}" must be between 1 and 100.`,
      };
    }
    const key = `${rowLabel.toLowerCase()}::${seatNumber}`;
    if (seen.has(key)) {
      return {
        ok: false,
        error: `Duplicate accessible seat "${part}".`,
      };
    }
    seen.add(key);
    refs.push({ rowLabel, seatNumber });
  }

  return { ok: true, refs };
}

export function validateSeatSections(sections: VenueSeatSectionInput[]): string | null {
  if (sections.length === 0) {
    return 'At least one section is required.';
  }

  const seenSections = new Set<string>();
  for (const section of sections) {
    const sectionKey = section.name.trim().toLowerCase();
    if (!sectionKey) {
      return 'Section name is required.';
    }
    if (seenSections.has(sectionKey)) {
      return `Duplicate section name "${section.name}" within venue.`;
    }
    seenSections.add(sectionKey);

    if (section.rows.length === 0) {
      return `Section "${section.name}" must have at least 1 row.`;
    }
    if (!Number.isInteger(section.seatsPerRow) || section.seatsPerRow < 1 || section.seatsPerRow > 100) {
      return `seatsPerRow in "${section.name}" must be between 1 and 100.`;
    }
    if (
      section.aisleAfterSeat !== undefined &&
      (!Number.isInteger(section.aisleAfterSeat) ||
        section.aisleAfterSeat < 1 ||
        section.aisleAfterSeat >= section.seatsPerRow)
    ) {
      return `aisleAfterSeat in "${section.name}" must be between 1 and ${section.seatsPerRow - 1}.`;
    }

    const seenRows = new Set<string>();
    for (const rowLabel of section.rows) {
      const rowKey = rowLabel.trim().toLowerCase();
      if (!rowKey) {
        return `Row label cannot be empty in section "${section.name}".`;
      }
      if (seenRows.has(rowKey)) {
        return `Duplicate row label "${rowLabel}" within section "${section.name}".`;
      }
      seenRows.add(rowKey);
    }

    const seenAccessible = new Set<string>();
    for (const ref of section.accessibleSeats) {
      if (!seenRows.has(ref.rowLabel.trim().toLowerCase())) {
        return `Accessible seat "${ref.rowLabel}-${ref.seatNumber}" references unknown row "${ref.rowLabel}" in section "${section.name}".`;
      }
      if (ref.seatNumber > section.seatsPerRow) {
        return `Accessible seat "${ref.rowLabel}-${ref.seatNumber}" exceeds seatsPerRow (${section.seatsPerRow}) in section "${section.name}".`;
      }
      const key = `${ref.rowLabel.trim().toLowerCase()}::${ref.seatNumber}`;
      if (seenAccessible.has(key)) {
        return `Duplicate accessible seat "${ref.rowLabel}-${ref.seatNumber}" in section "${section.name}".`;
      }
      seenAccessible.add(key);
    }
  }

  return null;
}

/**
 * Generates SVG seat coordinates matching the backend venues.service.ts formula
 * so organizers see an exact blueprint preview before submitting.
 */
export function buildVenueSeatPreview(
  sections: VenueSeatSectionInput[],
): OrganizerVenueSeatDto[] {
  const preview: OrganizerVenueSeatDto[] = [];
  const seatGapX = 38;
  const aisleGap = 52;
  const rowGapY = 42;
  const sectionGapY = 48;
  const leftMargin = 108;
  let currentY = 135;

  for (const section of sections) {
    const accessibleKeys = new Set(
      section.accessibleSeats.map((ref) => `${ref.rowLabel.toLowerCase()}::${ref.seatNumber}`),
    );

    for (const rowLabel of section.rows) {
      for (let s = 1; s <= section.seatsPerRow; s += 1) {
        const aisleOffset =
          section.aisleAfterSeat !== undefined && s > section.aisleAfterSeat ? aisleGap : 0;
        const x = leftMargin + (s - 1) * seatGapX + aisleOffset;
        const isAccessible = accessibleKeys.has(`${rowLabel.toLowerCase()}::${s}`);

        preview.push({
          id: `${section.name}-${rowLabel}-${s}`,
          section: section.name,
          rowLabel,
          seatNumber: String(s),
          x,
          y: currentY,
          isAccessible,
        });
      }
      currentY += rowGapY;
    }

    currentY += sectionGapY;
  }

  return preview;
}

export function computeSvgBounds(
  seats: Array<{ x: number; y: number }>,
): { width: number; height: number } {
  if (seats.length === 0) {
    return { width: 640, height: 240 };
  }
  const maxX = Math.max(...seats.map((s) => s.x));
  const maxY = Math.max(...seats.map((s) => s.y));
  return {
    width: Math.max(640, maxX + 100),
    height: Math.max(260, maxY + 80),
  };
}

export function validateCreateVenueForm(input: {
  name: string;
  city: string;
  address: string;
}): string | null {
  if (input.name.trim().length < 2) {
    return 'Venue name must be at least 2 characters.';
  }
  if (input.city.trim().length < 2) {
    return 'City must be at least 2 characters.';
  }
  if (input.address.trim().length < 5) {
    return 'Address must be at least 5 characters.';
  }
  return null;
}

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function validateCreateEventForm(input: {
  venueId: string;
  title: string;
  slug: string;
  category: string;
  description: string;
}): string | null {
  if (!input.venueId.trim()) {
    return 'Please select a venue.';
  }
  if (input.title.trim().length < 3) {
    return 'Title must be at least 3 characters.';
  }
  const slug = input.slug.trim().toLowerCase();
  if (slug.length > 0 && (slug.length < 3 || !SLUG_REGEX.test(slug))) {
    return 'Slug must be at least 3 characters and use lowercase letters, numbers, and hyphens only.';
  }
  if (input.category.trim().length < 2) {
    return 'Category must be at least 2 characters.';
  }
  if (input.description.trim().length < 10) {
    return 'Description must be at least 10 characters.';
  }
  return null;
}

export function validateCreateShowtimeForm(input: {
  startsAtLocal: string;
  sectionPricesRupees: Record<string, string>;
  sections: string[];
}): string | null {
  if (!input.startsAtLocal.trim()) {
    return 'Please choose a showtime date and time.';
  }
  const parsed = new Date(input.startsAtLocal);
  if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
    return 'Showtime start date and time must be strictly in the future.';
  }
  if (input.sections.length === 0) {
    return 'This venue has no seat sections yet. Generate seats before adding showtimes.';
  }
  for (const section of input.sections) {
    const raw = (input.sectionPricesRupees[section] ?? '').trim();
    const num = Number(raw);
    if (!raw || Number.isNaN(num) || num < 0) {
      return `Please enter a valid non-negative INR price for section "${section}".`;
    }
  }
  return null;
}

export const MONITOR_FALLBACK_POLL_MS = 30_000;

/**
 * Matches backend `isShowtimePubliclyAccessible()` eligibility:
 * only PUBLISHED events with SCHEDULED/ON_SALE showtimes strictly in the future
 * can join the public `show:${showtimeId}` Socket.IO room.
 */
export function shouldSubscribeShowtimeMonitor(
  monitor: Pick<ShowtimeMonitorResponseDto, 'showtime'> | null,
  nowMs = Date.now(),
): boolean {
  if (!monitor) return false;
  const { event, status, startsAt } = monitor.showtime;
  if (event.status !== 'PUBLISHED') return false;
  if (status !== 'SCHEDULED' && status !== 'ON_SALE') return false;
  const startsMs = Date.parse(startsAt);
  if (Number.isNaN(startsMs)) return false;
  return startsMs > nowMs;
}

/**
 * Bounded fallback polling runs ONLY when the showtime is eligible for realtime
 * updates AND the Socket.IO connection is currently disconnected/reconnecting.
 */
export function shouldPollShowtimeMonitor(
  eligible: boolean,
  status: RealtimeConnectionStatus,
): boolean {
  return eligible && status === 'reconnecting';
}

export interface MonitorRequestToken {
  epoch: number;
  showId: string | undefined;
  requestId: number;
}

export interface ShowtimeMonitorRequestTracker {
  enterShowtime: (showId: string | undefined) => void;
  beginRequest: () => MonitorRequestToken;
  isCurrent: (token: MonitorRequestToken) => boolean;
}

/**
 * Monotonic request tracker scoped to the active `showId`.
 * Ensures older responses, responses from a prior showtime, and responses
 * completing after unmount can never overwrite newer monitor state.
 */
export function createShowtimeMonitorRequestTracker(): ShowtimeMonitorRequestTracker {
  let epoch = 0;
  let activeShowId: string | undefined = undefined;
  let latestRequestId = 0;

  return {
    enterShowtime(showId: string | undefined): void {
      epoch += 1;
      activeShowId = showId;
    },
    beginRequest(): MonitorRequestToken {
      latestRequestId += 1;
      return {
        epoch,
        showId: activeShowId,
        requestId: latestRequestId,
      };
    },
    isCurrent(token: MonitorRequestToken): boolean {
      return (
        token.epoch === epoch &&
        token.showId === activeShowId &&
        token.requestId === latestRequestId
      );
    },
  };
}
