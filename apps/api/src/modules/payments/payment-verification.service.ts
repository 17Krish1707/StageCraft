import { prisma } from '../../config/prisma.js';
import { AppError } from '../../shared/errors.js';
import {
  emitSeatsUpdatedSafely,
  type SeatEventPublisher,
} from '../realtime/seat-events.publisher.js';
import {
  processVerifiedProviderPayment,
  type PaymentProcessingResult,
} from './payment-processing.service.js';
import {
  createRazorpayClient,
  type RazorpayClient,
  type RazorpayPayment,
} from './razorpay.client.js';
import { getRazorpayApiConfig, RazorpayConfigError } from './razorpay.config.js';
import { verifyRazorpayCheckoutSignature } from './razorpay.signature.js';

function resolveVerificationClient(params: {
  client?: RazorpayClient;
  keySecret?: string;
}): { client: RazorpayClient; keySecret: string } {
  if (params.client && params.keySecret) {
    return { client: params.client, keySecret: params.keySecret };
  }

  try {
    const config = getRazorpayApiConfig();
    const client =
      params.client ?? createRazorpayClient({ keyId: config.keyId, keySecret: config.keySecret });
    return { client, keySecret: params.keySecret ?? config.keySecret };
  } catch (error) {
    if (error instanceof RazorpayConfigError) {
      throw new AppError(500, error.code, error.message);
    }
    throw error;
  }
}

/**
 * Verifies a Razorpay Standard Checkout callback without trusting browser-claimed
 * order IDs, amounts, currencies, or payment statuses.
 *
 * All external provider HTTP calls happen strictly outside database transactions.
 */
export async function verifyCheckoutPayment(params: {
  userId: string;
  bookingId: string;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  client?: RazorpayClient;
  keySecret?: string;
  seatEventPublisher?: SeatEventPublisher;
}): Promise<PaymentProcessingResult> {
  const { client, keySecret } = resolveVerificationClient({
    client: params.client,
    keySecret: params.keySecret,
  });

  // 1. Load booking & PaymentAttempt (no transaction/lock held during remote call).
  const booking = await prisma.booking.findUnique({
    where: { id: params.bookingId },
    select: {
      id: true,
      userId: true,
      showtimeId: true,
      paymentAttempts: {
        where: { providerOrderId: { not: null } },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          providerOrderId: true,
          amountMinor: true,
          currencyCode: true,
          status: true,
        },
      },
    },
  });

  if (!booking) {
    return {
      status: 404,
      body: { error: 'BOOKING_NOT_FOUND', message: 'Booking not found.' },
    };
  }

  if (booking.userId !== params.userId) {
    return {
      status: 403,
      body: { error: 'FORBIDDEN', message: 'You do not have permission to verify this booking.' },
    };
  }

  const attempt = booking.paymentAttempts.find(
    (pa) => pa.providerOrderId === params.razorpayOrderId,
  );
  if (!attempt || !attempt.providerOrderId) {
    return {
      status: 400,
      body: {
        error: 'PAYMENT_ORDER_MISMATCH',
        message: 'Supplied Razorpay order ID does not match any order for this booking.',
      },
    };
  }

  // 2. Verify HMAC-SHA256 signature using the SERVER-STORED providerOrderId.
  const signatureValid = verifyRazorpayCheckoutSignature({
    serverOrderId: attempt.providerOrderId,
    paymentId: params.razorpayPaymentId,
    signature: params.razorpaySignature,
    keySecret,
  });

  if (!signatureValid) {
    return {
      status: 400,
      body: {
        error: 'INVALID_PAYMENT_SIGNATURE',
        message: 'Payment signature verification failed.',
      },
    };
  }

  // 3. Independently fetch payment state from Razorpay (OUTSIDE any DB transaction).
  let fetchedPayment: RazorpayPayment;
  try {
    fetchedPayment = await client.fetchPayment(params.razorpayPaymentId);
  } catch {
    return {
      status: 503,
      body: {
        error: 'PAYMENT_VERIFICATION_UNAVAILABLE',
        message:
          'Unable to verify payment status with the provider right now. Please retry shortly.',
      },
    };
  }

  if (fetchedPayment.id !== params.razorpayPaymentId) {
    return {
      status: 400,
      body: {
        error: 'PAYMENT_ID_MISMATCH',
        message: 'Provider returned a different payment ID than requested.',
      },
    };
  }

  // 4. Delegate atomic DB state transition to reusable payment-processing service.
  const result = await processVerifiedProviderPayment({
    bookingId: booking.id,
    paymentAttemptId: attempt.id,
    expectedOrderId: attempt.providerOrderId,
    providerPayment: fetchedPayment,
  });

  // Emit strictly AFTER the transaction has committed and ONLY when this call actually
  // transitioned the booking to CONFIRMED (not ALREADY_CONFIRMED, AUTHORIZED, FAILED, or refunds).
  if (result.body.outcome === 'CONFIRMED') {
    await emitSeatsUpdatedSafely(params.seatEventPublisher, booking.showtimeId);
  }

  return result;
}
