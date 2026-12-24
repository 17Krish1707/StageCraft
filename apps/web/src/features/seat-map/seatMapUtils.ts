import { ApiClientError } from '../../lib/api';
import type { PublicShowSeatsResponse } from '../../types/shows';
import type { SeatNode, SeatSectionMeta, ShowSeatMapData } from './types';

export const MAX_SEATS_PER_HOLD = 6;

export interface PendingHoldAttempt {
  showId: string;
  sortedSeatIds: string[];
  signature: string;
  idempotencyKey: string;
}

const DEFINITIVE_HOLD_ERROR_CODES = new Set([
  'SEATS_UNAVAILABLE',
  'SEATS_NOT_IN_SHOWTIME',
  'SHOWTIME_NOT_FOUND',
  'VALIDATION_ERROR',
]);

export function buildHoldSignature(showId: string, seatIds: string[]): string {
  return `${showId}:${[...seatIds].sort().join(',')}`;
}

export function resolvePendingHoldAttempt(
  current: PendingHoldAttempt | null,
  showId: string,
  seatIds: string[],
  generateKey: () => string,
): PendingHoldAttempt {
  const sortedSeatIds = [...seatIds].sort();
  const signature = `${showId}:${sortedSeatIds.join(',')}`;
  if (current && current.signature === signature) {
    return current;
  }
  return {
    showId,
    sortedSeatIds,
    signature,
    idempotencyKey: generateKey(),
  };
}

/**
 * Distinguishes known definitive business rejections from ambiguous outcomes
 * (network errors, timeouts, 5xx, IDEMPOTENCY_KEY_IN_PROGRESS, or unknown 409s).
 * Never clears a pending Idempotency-Key merely because HTTP status is 409.
 */
export function isDefinitiveHoldRejection(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) {
    return false;
  }
  if (error.status >= 500) {
    return false;
  }
  if (error.code === 'IDEMPOTENCY_KEY_IN_PROGRESS') {
    return false;
  }
  return DEFINITIVE_HOLD_ERROR_CODES.has(error.code);
}

export interface ShowtimeRequestToken {
  epoch: number;
  showId: string | undefined;
}

export interface RefreshRequestToken extends ShowtimeRequestToken {
  refreshId: number;
}

export interface HoldRequestToken extends ShowtimeRequestToken {
  requestId: number;
}

export interface ShowtimeRequestTracker {
  enterShowtime: (showId: string | undefined) => void;
  captureShowtimeToken: () => ShowtimeRequestToken;
  captureRefreshToken: () => RefreshRequestToken;
  beginHoldRequest: () => HoldRequestToken;
  isCurrentShowtime: (token: ShowtimeRequestToken) => boolean;
  isLatestRefresh: (token: RefreshRequestToken) => boolean;
  isActiveHoldRequest: (token: HoldRequestToken) => boolean;
  finishHoldRequest: (token: HoldRequestToken) => boolean;
}

/**
 * Tracks the active showtime epoch, latest seat-availability refresh ID, and
 * in-flight hold request identity so stale async responses from an earlier
 * showtime or an older refresh can never overwrite newer state.
 */
export function createShowtimeRequestTracker(): ShowtimeRequestTracker {
  let showtimeEpoch = 0;
  let currentShowId: string | undefined = undefined;
  let nextRefreshId = 0;
  let latestRefreshId: number | null = null;
  let nextRequestId = 0;
  let activeHoldRequestId: number | null = null;

  return {
    enterShowtime(showId: string | undefined) {
      showtimeEpoch += 1;
      currentShowId = showId;
      latestRefreshId = null;
      activeHoldRequestId = null;
    },

    captureShowtimeToken(): ShowtimeRequestToken {
      return {
        epoch: showtimeEpoch,
        showId: currentShowId,
      };
    },

    captureRefreshToken(): RefreshRequestToken {
      nextRefreshId += 1;
      const refreshId = nextRefreshId;
      latestRefreshId = refreshId;
      return {
        epoch: showtimeEpoch,
        showId: currentShowId,
        refreshId,
      };
    },

    beginHoldRequest(): HoldRequestToken {
      nextRequestId += 1;
      const requestId = nextRequestId;
      activeHoldRequestId = requestId;
      return {
        epoch: showtimeEpoch,
        showId: currentShowId,
        requestId,
      };
    },

    isCurrentShowtime(token: ShowtimeRequestToken): boolean {
      return token.epoch === showtimeEpoch && token.showId === currentShowId;
    },

    isLatestRefresh(token: RefreshRequestToken): boolean {
      return (
        token.epoch === showtimeEpoch &&
        token.showId === currentShowId &&
        latestRefreshId === token.refreshId
      );
    },

    isActiveHoldRequest(token: HoldRequestToken): boolean {
      return (
        token.epoch === showtimeEpoch &&
        token.showId === currentShowId &&
        activeHoldRequestId === token.requestId
      );
    },

    finishHoldRequest(token: HoldRequestToken): boolean {
      const ownsState =
        token.epoch === showtimeEpoch &&
        token.showId === currentShowId &&
        activeHoldRequestId === token.requestId;
      if (ownsState) {
        activeHoldRequestId = null;
      }
      return ownsState;
    },
  };
}

const STAGE_TOP_PADDING = 100;
const HORIZONTAL_PADDING = 70;
const BOTTOM_PADDING = 50;

export function mapShowSeatsToMapData(
  response: PublicShowSeatsResponse,
): ShowSeatMapData {
  const seats: SeatNode[] = response.seats.map((seat) => ({
    id: seat.seatId,
    showSeatId: seat.showSeatId,
    sectionName: seat.section,
    rowLabel: seat.rowLabel,
    seatNumber: seat.seatNumber,
    x: seat.x,
    y: seat.y,
    priceMinor: seat.priceMinor,
    currencyCode: seat.currencyCode,
    status: seat.status,
    isAccessible: seat.isAccessible,
  }));

  if (seats.length === 0) {
    return {
      showtimeId: response.showtimeId,
      stageLabel: 'STAGE',
      viewBoxWidth: 720,
      viewBoxHeight: 240,
      minSeatX: 100,
      maxSeatX: 620,
      sections: [],
      seats: [],
    };
  }

  const sectionMap = new Map<string, SeatSectionMeta>();
  let minX = seats[0].x;
  let maxX = seats[0].x;
  let minY = seats[0].y;
  let maxY = seats[0].y;

  for (const seat of seats) {
    if (seat.x < minX) minX = seat.x;
    if (seat.x > maxX) maxX = seat.x;
    if (seat.y < minY) minY = seat.y;
    if (seat.y > maxY) maxY = seat.y;

    const existing = sectionMap.get(seat.sectionName);
    if (!existing) {
      sectionMap.set(seat.sectionName, {
        name: seat.sectionName,
        minY: seat.y,
        minPriceMinor: seat.priceMinor,
        maxPriceMinor: seat.priceMinor,
        currencyCode: seat.currencyCode,
      });
    } else {
      existing.minY = Math.min(existing.minY, seat.y);
      existing.minPriceMinor = Math.min(existing.minPriceMinor, seat.priceMinor);
      existing.maxPriceMinor = Math.max(existing.maxPriceMinor, seat.priceMinor);
    }
  }

  const sections = Array.from(sectionMap.values()).sort((a, b) => a.minY - b.minY);
  const viewBoxWidth = Math.max(560, maxX + HORIZONTAL_PADDING);
  const viewBoxHeight = Math.max(240, maxY + BOTTOM_PADDING + Math.max(0, STAGE_TOP_PADDING - minY) * 0);

  return {
    showtimeId: response.showtimeId,
    stageLabel: 'STAGE',
    viewBoxWidth,
    viewBoxHeight,
    minSeatX: minX,
    maxSeatX: maxX,
    sections,
    seats,
  };
}

export function toggleSeatSelection(
  currentSelectedIds: string[],
  seat: Pick<SeatNode, 'id' | 'status'>,
  maxSeats = MAX_SEATS_PER_HOLD,
): { nextSelectedIds: string[]; limitReached: boolean } {
  if (seat.status !== 'AVAILABLE') {
    return { nextSelectedIds: currentSelectedIds, limitReached: false };
  }

  if (currentSelectedIds.includes(seat.id)) {
    return {
      nextSelectedIds: currentSelectedIds.filter((id) => id !== seat.id),
      limitReached: false,
    };
  }

  if (currentSelectedIds.length >= maxSeats) {
    return { nextSelectedIds: currentSelectedIds, limitReached: true };
  }

  return {
    nextSelectedIds: [...currentSelectedIds, seat.id],
    limitReached: false,
  };
}

/**
 * Derives remaining hold milliseconds from the server-provided absolute ISO expiry.
 * Handles background-tab timer throttling accurately because it never decrements a counter.
 */
export function computeRemainingMs(expiresAtIso: string, nowMs = Date.now()): number {
  const expiresMs = Date.parse(expiresAtIso);
  if (Number.isNaN(expiresMs)) return 0;
  return Math.max(0, expiresMs - nowMs);
}

export function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.ceil(Math.max(0, remainingMs) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
