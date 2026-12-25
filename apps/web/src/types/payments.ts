export type PaymentOrderStatus =
  | 'CREATING_ORDER'
  | 'ORDER_CREATED'
  | 'ORDER_CREATION_UNCERTAIN'
  | 'FAILED';

export type PaymentTransactionStatus = 'AUTHORIZED' | 'CAPTURED' | 'FAILED';

export type BookingStatus = 'PENDING_HOLD' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';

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
  status: PaymentTransactionStatus;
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
  status: PaymentOrderStatus;
  failureCode: string | null;
  failureDescription: string | null;
  createdAt: string;
  updatedAt: string;
  transactions: CustomerPaymentTransactionDto[];
}

export interface CustomerBookingDetailDto {
  id: string;
  status: BookingStatus;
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

export interface BookingDetailResponse {
  booking: CustomerBookingDetailDto;
}

export interface ReleaseHoldResponse {
  booking: {
    id: string;
    status: 'CANCELLED' | 'EXPIRED';
  };
  releasedSeatCount: number;
}

export interface RazorpayCheckoutConfigDto {
  keyId: string;
  orderId: string;
  amountMinor: number;
  currencyCode: string;
}

export interface CreatePaymentOrderResponse {
  paymentAttempt: {
    id: string;
    bookingId: string;
    provider: 'RAZORPAY';
    providerOrderId: string;
    amountMinor: number;
    currencyCode: string;
    status: PaymentOrderStatus;
  };
  checkout: RazorpayCheckoutConfigDto;
}

export interface VerifyPaymentPayload {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

export type VerifyPaymentOutcome =
  | 'CONFIRMED'
  | 'ALREADY_CONFIRMED'
  | 'PAYMENT_PENDING_CAPTURE'
  | 'PAYMENT_FAILED'
  | 'LATE_CAPTURE_REFUND_PENDING'
  | 'DUPLICATE_CAPTURE_REFUND_PENDING';

export interface VerifyPaymentResponse {
  outcome: VerifyPaymentOutcome;
  alreadyProcessed?: boolean;
  message?: string;
  booking: {
    id: string;
    status: BookingStatus;
    totalMinor: number;
    currencyCode: string;
    confirmedAt: string | null;
  };
  paymentTransaction: {
    id: string;
    providerPaymentId: string;
    amountMinor: number;
    currencyCode: string;
    status: PaymentTransactionStatus;
    capturedAt: string | null;
  };
  refund?: {
    id: string;
    amountMinor: number;
    currencyCode: string;
    reason: string;
    status: string;
  };
}
