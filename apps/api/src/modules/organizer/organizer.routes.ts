import { Router } from 'express';
import { AppError } from '../../shared/errors.js';
import { requireAuth, requireRole } from '../auth/auth.middleware.js';
import { getCurrentUserProfile } from '../auth/auth.service.js';
import {
  createDraftEventSchema,
  createShowtimeSchema,
  eventIdParamSchema,
} from '../events/events-organizer.schema.js';
import {
  createDraftEvent,
  createShowtimeWithInventory,
  publishOrganizerEvent,
} from '../events/events-organizer.service.js';
import {
  createVenueSchema,
  generateVenueSeatsSchema,
  venueIdParamSchema,
} from '../venues/venues.schema.js';
import { createVenue, generateVenueSeats } from '../venues/venues.service.js';

export const organizerRouter = Router();

// Every route under /api/organizer requires authenticated ORGANIZER or ADMIN
organizerRouter.use(requireAuth, requireRole('ORGANIZER', 'ADMIN'));

organizerRouter.get('/me', async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const user = await getCurrentUserProfile(req.auth.userId);
    res.status(200).json({ user });
  } catch (error) {
    next(error);
  }
});

organizerRouter.post('/venues', async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const parsed = createVenueSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid venue payload.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const venue = await createVenue(parsed.data, req.auth);
    res.status(201).json({ venue });
  } catch (error) {
    next(error);
  }
});

organizerRouter.post('/venues/:venueId/seats', async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const paramParsed = venueIdParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      const firstIssue = paramParsed.error.issues[0]?.message ?? 'Invalid venueId.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const bodyParsed = generateVenueSeatsSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      const firstIssue = bodyParsed.error.issues[0]?.message ?? 'Invalid seat layout payload.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const summary = await generateVenueSeats(
      paramParsed.data.venueId,
      bodyParsed.data,
      req.auth,
    );
    res.status(201).json(summary);
  } catch (error) {
    next(error);
  }
});

organizerRouter.post('/events', async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const parsed = createDraftEventSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid event payload.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const event = await createDraftEvent(parsed.data, req.auth);
    res.status(201).json({ event });
  } catch (error) {
    next(error);
  }
});

organizerRouter.post('/events/:eventId/showtimes', async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const paramParsed = eventIdParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      const firstIssue = paramParsed.error.issues[0]?.message ?? 'Invalid eventId.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const bodyParsed = createShowtimeSchema.safeParse(req.body);
    if (!bodyParsed.success) {
      const firstIssue = bodyParsed.error.issues[0]?.message ?? 'Invalid showtime payload.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const showtime = await createShowtimeWithInventory(
      paramParsed.data.eventId,
      bodyParsed.data,
      req.auth,
    );
    res.status(201).json({ showtime });
  } catch (error) {
    next(error);
  }
});

organizerRouter.patch('/events/:eventId/publish', async (req, res, next) => {
  try {
    if (!req.auth) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    }

    const paramParsed = eventIdParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      const firstIssue = paramParsed.error.issues[0]?.message ?? 'Invalid eventId.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const event = await publishOrganizerEvent(paramParsed.data.eventId, req.auth);
    res.status(200).json({ event });
  } catch (error) {
    next(error);
  }
});
