import { z } from 'zod';

export const MAX_SEATS_PER_HOLD = 6;
export const HOLD_DURATION_SECONDS = 300;

export const bookingIdParamSchema = z.object({
  bookingId: z.string().uuid('bookingId must be a valid UUID.'),
});

export const idempotencyKeyHeaderSchema = z
  .string({ required_error: 'Idempotency-Key header is required.' })
  .trim()
  .min(1, 'Idempotency-Key header cannot be empty.')
  .max(128, 'Idempotency-Key header must not exceed 128 characters.');

export const createHoldBodySchema = z
  .object({
    seatIds: z
      .array(z.string().uuid('Each seatId must be a valid UUID.'))
      .min(1, 'At least 1 seatId is required.')
      .max(MAX_SEATS_PER_HOLD, `Maximum ${MAX_SEATS_PER_HOLD} seats can be held at once.`),
  })
  .superRefine((data, ctx) => {
    const unique = new Set(data.seatIds);
    if (unique.size !== data.seatIds.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['seatIds'],
        message: 'Duplicate seatIds are not allowed.',
      });
    }
  });

export const createPaymentOrderBodySchema = z.object({}).strict();

export const verifyPaymentBodySchema = z
  .object({
    razorpay_order_id: z.string().trim().min(1, 'razorpay_order_id is required.'),
    razorpay_payment_id: z.string().trim().min(1, 'razorpay_payment_id is required.'),
    razorpay_signature: z.string().trim().min(1, 'razorpay_signature is required.'),
  })
  .strict();

export const listBookingsQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'limit must be at least 1')
    .max(50, 'limit must not exceed 50')
    .default(12),
});

export type CreateHoldBody = z.infer<typeof createHoldBodySchema>;
export type ListBookingsQuery = z.infer<typeof listBookingsQuerySchema>;

export interface HoldItemDto {
  showSeatId: string;
  seatId: string;
  priceMinor: number;
  currencyCode: string;
}

export interface HoldBookingResponse {
  booking: {
    id: string;
    showtimeId: string;
    status: 'PENDING_HOLD';
    totalMinor: number;
    currencyCode: string;
    expiresAt: string;
    createdAt: string;
    items: HoldItemDto[];
  };
}

export interface CustomerBookingItemDto {
  showSeatId: string;
  seatId: string;
  section: string;
  rowLabel: string;
  seatNumber: string;
  priceMinor: number;
  currencyCode: string;
}

export interface CustomerPaymentTransactionDto {
  id: string;
  providerPaymentId: string;
  amountMinor: number;
  currencyCode: string;
  status: 'AUTHORIZED' | 'CAPTURED' | 'FAILED';
  failureCode: string | null;
  failureDescription: string | null;
  capturedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerPaymentAttemptDto {
  id: string;
  provider: 'RAZORPAY';
  providerOrderId: string | null;
  amountMinor: number;
  currencyCode: string;
  status: 'CREATING_ORDER' | 'ORDER_CREATED' | 'ORDER_CREATION_UNCERTAIN' | 'FAILED';
  failureCode: string | null;
  failureDescription: string | null;
  createdAt: string;
  updatedAt: string;
  transactions: CustomerPaymentTransactionDto[];
}

export interface CustomerBookingDetailDto {
  id: string;
  status: 'PENDING_HOLD' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';
  totalMinor: number;
  currencyCode: string;
  expiresAt: string | null;
  confirmedAt: string | null;
  createdAt: string;
  event: {
    id: string;
    slug: string;
    title: string;
    category: string;
    venueName: string;
    venueCity: string;
  };
  showtime: {
    id: string;
    startsAt: string;
    status: 'SCHEDULED' | 'ON_SALE' | 'CLOSED';
  };
  items: CustomerBookingItemDto[];
  paymentAttempts: CustomerPaymentAttemptDto[];
}

export interface CustomerBookingListResponse {
  bookings: Array<{
    id: string;
    status: 'PENDING_HOLD' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';
    totalMinor: number;
    currencyCode: string;
    expiresAt: string | null;
    confirmedAt: string | null;
    createdAt: string;
    itemCount: number;
    event: {
      slug: string;
      title: string;
      venueName: string;
      venueCity: string;
    };
    showtime: {
      id: string;
      startsAt: string;
    };
  }>;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
