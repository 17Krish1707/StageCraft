import type { CookieOptions, Response } from 'express';
import { env } from '../../config/env.js';

export const REFRESH_COOKIE_NAME = 'stagecraft_refresh';

function getBaseRefreshCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/api/auth',
  };
}

export function setRefreshCookie(res: Response, rawToken: string, expiresAt: Date): void {
  const maxAge = Math.max(0, expiresAt.getTime() - Date.now());
  res.cookie(REFRESH_COOKIE_NAME, rawToken, {
    ...getBaseRefreshCookieOptions(),
    maxAge,
    expires: expiresAt,
  });
}

export function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE_NAME, getBaseRefreshCookieOptions());
}
