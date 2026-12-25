import { apiFetch } from '../../lib/api';
import type {
  BookingDetailResponse,
  CreatePaymentOrderResponse,
  ReleaseHoldResponse,
  VerifyPaymentPayload,
  VerifyPaymentResponse,
} from '../../types/payments';

export function generatePaymentOrderIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `pay-order-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export async function createPaymentOrderApi(
  bookingId: string,
  idempotencyKey: string,
): Promise<CreatePaymentOrderResponse> {
  return apiFetch<CreatePaymentOrderResponse>(
    `/api/bookings/${encodeURIComponent(bookingId)}/payments/order`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({}),
    },
  );
}

export async function verifyCheckoutPaymentApi(
  bookingId: string,
  payload: VerifyPaymentPayload,
): Promise<VerifyPaymentResponse> {
  return apiFetch<VerifyPaymentResponse>(
    `/api/bookings/${encodeURIComponent(bookingId)}/payments/verify`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        razorpay_order_id: payload.razorpay_order_id,
        razorpay_payment_id: payload.razorpay_payment_id,
        razorpay_signature: payload.razorpay_signature,
      }),
    },
  );
}

export async function fetchBookingDetailsApi(
  bookingId: string,
  signal?: AbortSignal,
): Promise<BookingDetailResponse> {
  return apiFetch<BookingDetailResponse>(
    `/api/bookings/${encodeURIComponent(bookingId)}`,
    {
      method: 'GET',
      signal,
    },
  );
}

export async function releaseBookingHoldApi(
  bookingId: string,
  signal?: AbortSignal,
): Promise<ReleaseHoldResponse> {
  return apiFetch<ReleaseHoldResponse>(
    `/api/bookings/${encodeURIComponent(bookingId)}/hold`,
    {
      method: 'DELETE',
      signal,
    },
  );
}
