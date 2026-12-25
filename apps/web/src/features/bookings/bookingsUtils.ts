import type {
  CustomerBookingListItemDto,
  CustomerBookingListPagination,
} from '../../types/bookings';

export type BookingBadgeTone = 'neutral' | 'accent' | 'subtle' | 'outline';

export interface BookingActionMeta {
  statusLabel: string;
  badgeTone: BookingBadgeTone;
  primaryLabel: string;
  primaryTo: string;
  primaryVariant: 'primary' | 'accent' | 'secondary';
  secondaryLabel: string | null;
  secondaryTo: string | null;
  note: string | null;
  isHoldElapsed: boolean;
}

/**
 * Returns true only when the booking is PENDING_HOLD and its server-provided
 * expiresAt timestamp is valid and strictly in the future.
 */
export function isPendingHoldActive(
  booking: Pick<CustomerBookingListItemDto, 'status' | 'expiresAt'>,
  nowMs = Date.now(),
): boolean {
  if (booking.status !== 'PENDING_HOLD' || !booking.expiresAt) {
    return false;
  }
  const expiresMs = Date.parse(booking.expiresAt);
  if (Number.isNaN(expiresMs)) {
    return false;
  }
  return expiresMs > nowMs;
}

/**
 * Derives display metadata and navigation actions for a customer booking entry.
 * For PENDING_HOLD bookings whose hold time has elapsed, we intentionally avoid
 * claiming the backend status is EXPIRED until the API returns EXPIRED.
 */
export function getBookingActionMeta(
  booking: Pick<CustomerBookingListItemDto, 'id' | 'status' | 'expiresAt'>,
  nowMs = Date.now(),
): BookingActionMeta {
  const detailsPath = `/bookings/${booking.id}`;

  switch (booking.status) {
    case 'CONFIRMED':
      return {
        statusLabel: 'Confirmed',
        badgeTone: 'accent',
        primaryLabel: 'View Ticket',
        primaryTo: detailsPath,
        primaryVariant: 'primary',
        secondaryLabel: null,
        secondaryTo: null,
        note: null,
        isHoldElapsed: false,
      };
    case 'PENDING_HOLD':
      if (isPendingHoldActive(booking, nowMs)) {
        return {
          statusLabel: 'Pending Hold',
          badgeTone: 'outline',
          primaryLabel: 'Continue Checkout',
          primaryTo: `${detailsPath}/checkout`,
          primaryVariant: 'accent',
          secondaryLabel: 'View Details',
          secondaryTo: detailsPath,
          note: null,
          isHoldElapsed: false,
        };
      }
      return {
        statusLabel: 'Pending Hold',
        badgeTone: 'neutral',
        primaryLabel: 'View Details',
        primaryTo: detailsPath,
        primaryVariant: 'secondary',
        secondaryLabel: null,
        secondaryTo: null,
        note: 'Hold time has elapsed. Open booking details to check the latest status.',
        isHoldElapsed: true,
      };
    case 'EXPIRED':
      return {
        statusLabel: 'Expired',
        badgeTone: 'subtle',
        primaryLabel: 'View Details',
        primaryTo: detailsPath,
        primaryVariant: 'secondary',
        secondaryLabel: null,
        secondaryTo: null,
        note: null,
        isHoldElapsed: false,
      };
    case 'CANCELLED':
      return {
        statusLabel: 'Cancelled',
        badgeTone: 'subtle',
        primaryLabel: 'View Details',
        primaryTo: detailsPath,
        primaryVariant: 'secondary',
        secondaryLabel: null,
        secondaryTo: null,
        note: null,
        isHoldElapsed: false,
      };
  }
}

export function formatSeatCountLabel(itemCount: number): string {
  return `${itemCount} ${itemCount === 1 ? 'seat' : 'seats'}`;
}

export function canGoToPreviousPage(pagination: CustomerBookingListPagination): boolean {
  return pagination.totalPages > 0 && pagination.page > 1;
}

export function canGoToNextPage(pagination: CustomerBookingListPagination): boolean {
  return pagination.totalPages > 0 && pagination.page < pagination.totalPages;
}

export interface BookingsListRequestTracker {
  beginRequest: () => number;
  isCurrent: (requestId: number) => boolean;
  invalidate: () => void;
}

/**
 * Tracks the latest list request ID so stale responses from earlier pages or
 * unmounted views cannot overwrite newer booking list state.
 */
export function createBookingsListRequestTracker(): BookingsListRequestTracker {
  let latestRequestId = 0;

  return {
    beginRequest(): number {
      latestRequestId += 1;
      return latestRequestId;
    },
    isCurrent(requestId: number): boolean {
      return requestId === latestRequestId;
    },
    invalidate(): void {
      latestRequestId += 1;
    },
  };
}
