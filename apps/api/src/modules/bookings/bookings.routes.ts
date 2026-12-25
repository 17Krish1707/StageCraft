import { Router } from 'express';
import { AppError } from '../../shared/errors.js';
import { requireAuth, requireRole } from '../auth/auth.middleware.js';
import {
  bookingIdParamSchema,
  createPaymentOrderBodySchema,
  idempotencyKeyHeaderSchema,
  listBookingsQuerySchema,
  verifyPaymentBodySchema,
} from './bookings.schema.js';
import { createOrReconcilePaymentOrder } from '../payments/payment-orders.service.js';
import { verifyCheckoutPayment } from '../payments/payment-verification.service.js';
import type { SeatEventPublisher } from '../realtime/seat-events.publisher.js';
import {
  getCustomerBookingById,
  listCustomerBookings,
  releasePendingHold,
} from './bookings.service.js';

export function createBookingsRouter(options: { seatEventPublisher?: SeatEventPublisher } = {}) {
  const bookingsRouter = Router();

bookingsRouter.use(requireAuth, requireRole('CUSTOMER'));

bookingsRouter.get('/me', async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const parsed = listBookingsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid pagination query.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const result = await listCustomerBookings(req.auth.userId, parsed.data);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});

bookingsRouter.get('/:bookingId', async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const paramParsed = bookingIdParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      const firstIssue = paramParsed.error.issues[0]?.message ?? 'Invalid bookingId.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const result = await getCustomerBookingById(req.auth.userId, paramParsed.data.bookingId);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});

bookingsRouter.post('/:bookingId/payments/order', async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const paramParsed = bookingIdParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      const firstIssue = paramParsed.error.issues[0]?.message ?? 'Invalid bookingId.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const keyParsed = idempotencyKeyHeaderSchema.safeParse(req.headers['idempotency-key']);
    if (!keyParsed.success) {
      const firstIssue =
        keyParsed.error.issues[0]?.message ?? 'Idempotency-Key header is required.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const bodyParsed = createPaymentOrderBodySchema.safeParse(req.body ?? {});
    if (!bodyParsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Request body must be empty; amount, currency, and order details are derived server-side.',
      );
    }

    const result = await createOrReconcilePaymentOrder({
      userId: req.auth.userId,
      bookingId: paramParsed.data.bookingId,
      idempotencyKey: keyParsed.data,
    });

    res.status(result.status).json(result.body);
  } catch (error) {
    next(error);
  }
});

bookingsRouter.post('/:bookingId/payments/verify', async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const paramParsed = bookingIdParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      const firstIssue = paramParsed.error.issues[0]?.message ?? 'Invalid bookingId.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const bodyParsed = verifyPaymentBodySchema.safeParse(req.body ?? {});
    if (!bodyParsed.success) {
      const firstIssue =
        bodyParsed.error.issues[0]?.message ?? 'Invalid payment verification payload.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const result = await verifyCheckoutPayment({
      userId: req.auth.userId,
      bookingId: paramParsed.data.bookingId,
      razorpayOrderId: bodyParsed.data.razorpay_order_id,
      razorpayPaymentId: bodyParsed.data.razorpay_payment_id,
      razorpaySignature: bodyParsed.data.razorpay_signature,
      seatEventPublisher: options.seatEventPublisher,
    });

    res.status(result.status).json(result.body);
  } catch (error) {
    next(error);
  }
});

bookingsRouter.delete('/:bookingId/hold', async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const paramParsed = bookingIdParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      const firstIssue = paramParsed.error.issues[0]?.message ?? 'Invalid bookingId.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const result = await releasePendingHold({
      userId: req.auth.userId,
      bookingId: paramParsed.data.bookingId,
      seatEventPublisher: options.seatEventPublisher,
    });

    res.status(result.status).json(result.body);
  } catch (error) {
    next(error);
  }
});

  return bookingsRouter;
}

export const bookingsRouter = createBookingsRouter();
