import { ApiClientError } from '../../lib/api';
import type {
  CustomerBookingDetailDto,
  CustomerPaymentTransactionDto,
  VerifyPaymentPayload,
} from '../../types/payments';

const AMBIGUOUS_ORDER_ERROR_CODES = new Set([
  'IDEMPOTENCY_KEY_IN_PROGRESS',
  'PAYMENT_ORDER_IN_PROGRESS',
  'PAYMENT_ORDER_UNCERTAIN',
]);

export function resolveOrderIdempotencyKey(
  currentKey: string | null,
  generateKey: () => string,
): string {
  return currentKey ?? generateKey();
}

export function isAmbiguousOrderError(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) {
    return true;
  }
  // PAYMENT_CONFIG_ERROR happens before any PaymentAttempt or provider call is made.
  if (error.code === 'PAYMENT_CONFIG_ERROR') {
    return false;
  }
  if (error.status >= 500) {
    return true;
  }
  return AMBIGUOUS_ORDER_ERROR_CODES.has(error.code);
}

/**
 * PAYMENT_ORDER_AMBIGUOUS requires manual reconciliation and must not be
 * silently retried or reset to a new idempotency key.
 */
export function isManualReconciliationOrderError(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'PAYMENT_ORDER_AMBIGUOUS';
}

/**
 * Only a definitive PAYMENT_ORDER_FAILED (no Razorpay order created),
 * IDEMPOTENCY_KEY_CONFLICT, or PAYMENT_CONFIG_ERROR (rejected before any
 * attempt row or provider call) permits generating a new Idempotency-Key.
 * PAYMENT_ORDER_IN_PROGRESS, IDEMPOTENCY_KEY_IN_PROGRESS, PAYMENT_ORDER_UNCERTAIN,
 * and PAYMENT_ORDER_AMBIGUOUS must retain the key.
 */
export function shouldResetOrderIdempotencyKey(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    (error.code === 'PAYMENT_ORDER_FAILED' ||
      error.code === 'IDEMPOTENCY_KEY_CONFLICT' ||
      error.code === 'PAYMENT_CONFIG_ERROR')
  );
}

export interface BookingRequestToken {
  epoch: number;
  bookingId: string | undefined;
}

export interface OwnedRazorpayInstance<T extends { close?: () => void } = { close?: () => void }> {
  token: BookingRequestToken;
  instance: T;
}

/**
 * Safely closes a Razorpay Checkout instance only if it is owned by the
 * specified booking token (same epoch and bookingId), preventing cleanup of
 * booking A from closing a newer booking B's instance.
 */
export function closeOwnedRazorpayInstance<T extends { close?: () => void }>(
  current: OwnedRazorpayInstance<T> | null,
  expectedToken: BookingRequestToken,
): OwnedRazorpayInstance<T> | null {
  if (!current) {
    return null;
  }
  const isOwner =
    current.token.epoch === expectedToken.epoch &&
    current.token.bookingId === expectedToken.bookingId;
  if (!isOwner) {
    return current;
  }
  try {
    current.instance.close?.();
  } catch {
    // Ignore errors from closing an already-detached or closed Checkout instance.
  }
  return null;
}

/**
 * Prevents rendering stale booking details from a previous route under a new bookingId.
 */
export function doesBookingMatchRoute(
  booking: Pick<CustomerBookingDetailDto, 'id'> | null,
  routeBookingId: string | undefined,
): boolean {
  return booking !== null && Boolean(routeBookingId) && booking.id === routeBookingId;
}

export interface BookingLoadToken extends BookingRequestToken {
  loadId: number;
}

export interface BookingRequestTracker {
  enterBooking: (bookingId: string | undefined) => void;
  captureToken: () => BookingRequestToken;
  isCurrentBooking: (token: BookingRequestToken) => boolean;
  beginLoad: () => BookingLoadToken;
  isCurrentLoad: (token: BookingLoadToken) => boolean;
}

/**
 * Tracks the active booking epoch and monotonic load ID so stale async
 * responses from booking A or older refreshes for the same booking cannot
 * overwrite newer state after navigation, refresh races, or unmount.
 */
export function createBookingRequestTracker(): BookingRequestTracker {
  let epoch = 0;
  let currentBookingId: string | undefined = undefined;
  let latestLoadId = 0;

  return {
    enterBooking(bookingId: string | undefined) {
      epoch += 1;
      currentBookingId = bookingId;
    },
    captureToken(): BookingRequestToken {
      return { epoch, bookingId: currentBookingId };
    },
    isCurrentBooking(token: BookingRequestToken): boolean {
      return token.epoch === epoch && token.bookingId === currentBookingId;
    },
    beginLoad(): BookingLoadToken {
      latestLoadId += 1;
      return { epoch, bookingId: currentBookingId, loadId: latestLoadId };
    },
    isCurrentLoad(token: BookingLoadToken): boolean {
      return (
        token.epoch === epoch &&
        token.bookingId === currentBookingId &&
        token.loadId === latestLoadId
      );
    },
  };
}

/**
 * Returns true only when the booking is still PENDING_HOLD and its
 * server-provided expiresAt timestamp is strictly in the future.
 */
export function canProceedToPayment(
  booking: Pick<CustomerBookingDetailDto, 'status' | 'expiresAt'>,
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

export function isAmbiguousVerifyError(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) {
    return true;
  }
  if (error.status >= 500) {
    return true;
  }
  return error.code === 'PAYMENT_VERIFICATION_UNAVAILABLE';
}

export function extractVerifyPayload(
  response: VerifyPaymentPayload,
): VerifyPaymentPayload {
  return {
    razorpay_order_id: response.razorpay_order_id,
    razorpay_payment_id: response.razorpay_payment_id,
    razorpay_signature: response.razorpay_signature,
  };
}

export type ConfirmationViewKind =
  | 'CONFIRMED'
  | 'CONFIRMED_DUPLICATE_CAPTURE'
  | 'PENDING_AUTHORIZED'
  | 'PENDING_FAILED'
  | 'PENDING_HOLD'
  | 'EXPIRED_WITH_CAPTURE'
  | 'EXPIRED'
  | 'CANCELLED';

export interface ConfirmationViewState {
  kind: ConfirmationViewKind;
  allTransactions: CustomerPaymentTransactionDto[];
  capturedTransactions: CustomerPaymentTransactionDto[];
  latestTransaction: CustomerPaymentTransactionDto | null;
}

/**
 * Derives the customer-facing booking confirmation state strictly from
 * backend booking details, paymentAttempts, and nested transactions.
 */
export function deriveConfirmationViewState(
  booking: CustomerBookingDetailDto,
): ConfirmationViewState {
  const allTransactions = booking.paymentAttempts
    .flatMap((attempt) => attempt.transactions)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

  const capturedTransactions = allTransactions.filter((tx) => tx.status === 'CAPTURED');
  const authorizedTransactions = allTransactions.filter((tx) => tx.status === 'AUTHORIZED');
  const latestTransaction =
    allTransactions.length > 0 ? allTransactions[allTransactions.length - 1] : null;

  if (booking.status === 'CONFIRMED') {
    return {
      kind:
        capturedTransactions.length > 1
          ? 'CONFIRMED_DUPLICATE_CAPTURE'
          : 'CONFIRMED',
      allTransactions,
      capturedTransactions,
      latestTransaction,
    };
  }

  if (booking.status === 'CANCELLED') {
    return {
      kind: 'CANCELLED',
      allTransactions,
      capturedTransactions,
      latestTransaction,
    };
  }

  if (booking.status === 'EXPIRED') {
    return {
      kind: capturedTransactions.length > 0 ? 'EXPIRED_WITH_CAPTURE' : 'EXPIRED',
      allTransactions,
      capturedTransactions,
      latestTransaction,
    };
  }

  // PENDING_HOLD
  if (authorizedTransactions.length > 0) {
    return {
      kind: 'PENDING_AUTHORIZED',
      allTransactions,
      capturedTransactions,
      latestTransaction,
    };
  }

  if (latestTransaction?.status === 'FAILED') {
    return {
      kind: 'PENDING_FAILED',
      allTransactions,
      capturedTransactions,
      latestTransaction,
    };
  }

  return {
    kind: 'PENDING_HOLD',
    allTransactions,
    capturedTransactions,
    latestTransaction,
  };
}

/**
 * Returns true only for confirmed bookings that should render the printable
 * Stagecraft editorial ticket pass.
 */
export function isTicketPassView(viewKind: ConfirmationViewKind): boolean {
  return viewKind === 'CONFIRMED' || viewKind === 'CONFIRMED_DUPLICATE_CAPTURE';
}

/**
 * Returns true only when the booking is still PENDING_HOLD and has NOT
 * progressed to an authorized payment awaiting capture.
 * Confirmed, expired, and cancelled bookings can never be released.
 */
export function canReleaseHold(
  booking: Pick<CustomerBookingDetailDto, 'status'>,
  viewKind: ConfirmationViewKind,
): boolean {
  return booking.status === 'PENDING_HOLD' && viewKind !== 'PENDING_AUTHORIZED';
}
