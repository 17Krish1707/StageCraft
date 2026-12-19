import { Router } from 'express';
import { AppError } from '../../shared/errors.js';
import { requireAuth } from './auth.middleware.js';
import { loginSchema, registerSchema } from './auth.schema.js';
import {
  getCurrentUserProfile,
  loginUser,
  registerCustomer,
} from './auth.service.js';

export const authRouter = Router();

authRouter.post('/register', async (req, res, next) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid registration payload.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const result = await registerCustomer(parsed.data);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid login payload.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const result = await loginUser(parsed.data);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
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
