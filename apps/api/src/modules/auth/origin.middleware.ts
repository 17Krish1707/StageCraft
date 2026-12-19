import type { NextFunction, Request, Response } from 'express';
import { env } from '../../config/env.js';
import { AppError } from '../../shared/errors.js';

function getAllowedOrigins(): string[] {
  return env.CORS_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function extractRequestOrigin(req: Request): string | null {
  const originHeader = req.headers.origin;
  if (typeof originHeader === 'string' && originHeader.length > 0) {
    return originHeader;
  }

  const refererHeader = req.headers.referer;
  if (typeof refererHeader === 'string' && refererHeader.length > 0) {
    try {
      return new URL(refererHeader).origin;
    } catch {
      return 'INVALID_REFERER';
    }
  }

  return null;
}

/**
 * Validates that browser-originated requests to cookie-setting or cookie-consuming
 * auth endpoints come strictly from the configured trusted frontend origin.
 * In production, requests missing both Origin and Referer are also rejected.
 */
export function requireTrustedOrigin(req: Request, _res: Response, next: NextFunction): void {
  const requestOrigin = extractRequestOrigin(req);

  if (requestOrigin === null) {
    if (env.NODE_ENV === 'production') {
      next(new AppError(403, 'UNTRUSTED_ORIGIN', 'Origin or Referer header is required.'));
      return;
    }
    // Non-browser clients (e.g. curl/Supertest) in development/test may omit Origin and Referer.
    next();
    return;
  }

  const allowedOrigins = getAllowedOrigins();
  if (!allowedOrigins.includes(requestOrigin)) {
    next(new AppError(403, 'UNTRUSTED_ORIGIN', 'Request origin is not permitted.'));
    return;
  }

  next();
}
