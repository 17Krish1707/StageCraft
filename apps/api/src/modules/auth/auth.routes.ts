import { Router } from 'express';
import { AppError } from '../../shared/errors.js';
import {
  createRateLimitMiddleware,
  createRateLimitStore,
  getDefaultRateLimitPolicies,
  type RateLimitPolicy,
  type RateLimitStore,
} from '../../shared/rate-limiter.js';
import { requireAuth } from './auth.middleware.js';
import { loginSchema, registerSchema } from './auth.schema.js';
import {
  getCurrentUserProfile,
  loginUser,
  registerCustomer,
} from './auth.service.js';
import { requireTrustedOrigin } from './origin.middleware.js';
import {
  clearRefreshCookie,
  REFRESH_COOKIE_NAME,
  setRefreshCookie,
} from './refresh-cookie.js';
import {
  createRefreshSession,
  revokeRefreshSessionByToken,
  rotateRefreshSession,
} from './refresh-session.service.js';

export interface CreateAuthRouterOptions {
  rateLimitStore?: RateLimitStore;
  rateLimitPolicy?: RateLimitPolicy;
}

export function createAuthRouter(options: CreateAuthRouterOptions = {}) {
  const authRouter = Router();
  const store = options.rateLimitStore ?? createRateLimitStore();
  const policy = options.rateLimitPolicy ?? getDefaultRateLimitPolicies().authIp;

  const authIpLimiter = createRateLimitMiddleware({
    store,
    prefix: 'auth:ip',
    policy,
    keyGenerator: (req) => req.ip || 'unknown',
    message: 'Too many authentication requests. Please try again later.',
  });

  authRouter.post('/register', authIpLimiter, requireTrustedOrigin, async (req, res, next) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid registration payload.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const result = await registerCustomer(parsed.data);
    const session = await createRefreshSession(result.user.id);
    setRefreshCookie(res, session.rawRefreshToken, session.expiresAt);

    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

  authRouter.post('/login', authIpLimiter, requireTrustedOrigin, async (req, res, next) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid login payload.';
      throw new AppError(400, 'VALIDATION_ERROR', firstIssue);
    }

    const result = await loginUser(parsed.data);
    const session = await createRefreshSession(result.user.id);
    setRefreshCookie(res, session.rawRefreshToken, session.expiresAt);

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});

  authRouter.post('/refresh', authIpLimiter, requireTrustedOrigin, async (req, res, next) => {
  try {
    const rawToken = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    if (!rawToken) {
      throw new AppError(401, 'MISSING_REFRESH_TOKEN', 'Refresh token cookie is missing.');
    }

    const rotated = await rotateRefreshSession(rawToken);
    setRefreshCookie(res, rotated.rawRefreshToken, rotated.expiresAt);

    res.status(200).json(rotated.auth);
  } catch (error) {
    clearRefreshCookie(res);
    next(error);
  }
});

  authRouter.post('/logout', authIpLimiter, requireTrustedOrigin, async (req, res, next) => {
  try {
    const rawToken = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    await revokeRefreshSessionByToken(rawToken);
    clearRefreshCookie(res);

    res.status(200).json({ loggedOut: true });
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

  return authRouter;
}

export const authRouter = createAuthRouter();
