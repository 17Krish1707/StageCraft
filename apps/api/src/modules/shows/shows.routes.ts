import { Router } from 'express';
import { AppError } from '../../shared/errors.js';
import {
  createRateLimitMiddleware,
  createRateLimitStore,
  getDefaultRateLimitPolicies,
  type RateLimitPolicy,
  type RateLimitStore,
} from '../../shared/rate-limiter.js';
import { requireAuth, requireRole } from '../auth/auth.middleware.js';
import {
  createHoldBodySchema,
  idempotencyKeyHeaderSchema,
} from '../bookings/bookings.schema.js';
import { acquireSeatHold } from '../bookings/bookings.service.js';
import type { SeatEventPublisher } from '../realtime/seat-events.publisher.js';
import { showIdParamSchema } from './shows.schema.js';
import { getPublicShowSeats } from './shows.service.js';

export interface CreateShowsRouterOptions {
  seatEventPublisher?: SeatEventPublisher;
  rateLimitStore?: RateLimitStore;
  holdIpPolicy?: RateLimitPolicy;
  holdUserPolicy?: RateLimitPolicy;
}

export function createShowsRouter(options: CreateShowsRouterOptions = {}) {
  const router = Router();
  const defaults = getDefaultRateLimitPolicies();
  const store = options.rateLimitStore ?? createRateLimitStore();

  const holdIpLimiter = createRateLimitMiddleware({
    store,
    prefix: 'hold:ip',
    policy: options.holdIpPolicy ?? defaults.holdIp,
    keyGenerator: (req) => req.ip || 'unknown',
    message: 'Too many seat hold requests from this IP. Please slow down.',
  });

  const holdUserLimiter = createRateLimitMiddleware({
    store,
    prefix: 'hold:user',
    policy: options.holdUserPolicy ?? defaults.holdUser,
    keyGenerator: (req) => req.auth?.userId ?? 'anonymous',
    message: 'Too many seat hold requests for this account. Please slow down.',
  });

  router.get('/:showId/seats', async (req, res, next) => {
    try {
      const parsed = showIdParamSchema.safeParse(req.params);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid showId.';
        throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
      }

      const result = await getPublicShowSeats(parsed.data.showId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post(
    '/:showId/holds',
    holdIpLimiter,
    requireAuth,
    requireRole('CUSTOMER'),
    holdUserLimiter,
    async (req, res, next) => {
      try {
        if (!req.auth) {
          throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
        }

        const paramParsed = showIdParamSchema.safeParse(req.params);
        if (!paramParsed.success) {
          const firstIssue = paramParsed.error.issues[0]?.message ?? 'Invalid showId.';
          throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
        }

        const keyParsed = idempotencyKeyHeaderSchema.safeParse(req.headers['idempotency-key']);
        if (!keyParsed.success) {
          const firstIssue =
            keyParsed.error.issues[0]?.message ?? 'Idempotency-Key header is required.';
          throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
        }

        const bodyParsed = createHoldBodySchema.safeParse(req.body);
        if (!bodyParsed.success) {
          const firstIssue = bodyParsed.error.issues[0]?.message ?? 'Invalid hold request body.';
          throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
        }

        const result = await acquireSeatHold({
          userId: req.auth.userId,
          showId: paramParsed.data.showId,
          seatIds: bodyParsed.data.seatIds,
          idempotencyKey: keyParsed.data,
          seatEventPublisher: options.seatEventPublisher,
        });

        res.status(result.status).json(result.body);
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}

export const showsRouter = createShowsRouter();
