import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';
import type { UserRole } from '../../generated/prisma/enums.js';
import { AppError } from '../../shared/errors.js';

const VALID_ROLES = new Set<UserRole>(['CUSTOMER', 'ORGANIZER', 'ADMIN']);

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    next(new AppError(401, 'UNAUTHORIZED', 'Missing Authorization header.'));
    return;
  }

  const parts = authHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1]) {
    next(new AppError(401, 'UNAUTHORIZED', 'Authorization header must use Bearer token format.'));
    return;
  }
  const token = parts[1];

  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
    });

    if (
      typeof decoded !== 'object' ||
      decoded === null ||
      typeof decoded.sub !== 'string' ||
      typeof decoded.role !== 'string' ||
      !VALID_ROLES.has(decoded.role as UserRole)
    ) {
      next(new AppError(401, 'INVALID_TOKEN', 'Invalid access token claims.'));
      return;
    }

    req.auth = {
      userId: decoded.sub,
      role: decoded.role as UserRole,
    };
    next();
  } catch {
    next(new AppError(401, 'INVALID_TOKEN', 'Invalid or expired access token.'));
  }
}
