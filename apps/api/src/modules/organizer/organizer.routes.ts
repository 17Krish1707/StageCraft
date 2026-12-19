import { Router } from 'express';
import { AppError } from '../../shared/errors.js';
import { requireAuth, requireRole } from '../auth/auth.middleware.js';
import { getCurrentUserProfile } from '../auth/auth.service.js';

export const organizerRouter = Router();

organizerRouter.get(
  '/me',
  requireAuth,
  requireRole('ORGANIZER', 'ADMIN'),
  async (req, res, next) => {
    try {
      if (!req.auth) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
      }

      const user = await getCurrentUserProfile(req.auth.userId);
      res.status(200).json({ user });
    } catch (error) {
      next(error);
    }
  },
);
