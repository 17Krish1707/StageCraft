import { Router } from 'express';
import { AppError } from '../../shared/errors.js';
import { eventSlugParamSchema, listEventsQuerySchema } from './events.schema.js';
import { getPublishedEventBySlug, listPublishedEvents } from './events.service.js';

export const eventsRouter = Router();

eventsRouter.get('/', async (req, res, next) => {
  try {
    const parsed = listEventsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid event query parameters.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const result = await listPublishedEvents(parsed.data);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});

eventsRouter.get('/:slug', async (req, res, next) => {
  try {
    const parsed = eventSlugParamSchema.safeParse(req.params);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid event slug.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const result = await getPublishedEventBySlug(parsed.data.slug);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});
