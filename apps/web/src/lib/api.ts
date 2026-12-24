import type { AuthResponse } from '../types/auth';

export interface BackendErrorBody {
  error?: string;
  message?: string;
}

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

// Access JWT is kept strictly in JS memory — never persisted in localStorage or sessionStorage.
let inMemoryAccessToken: string | null = null;
// Single-flight promise ensures concurrent 401s share ONE /api/auth/refresh request.
let refreshInFlight: Promise<string | null> | null = null;
let onAuthLostHandler: (() => void) | null = null;

const REFRESH_EXCLUDED_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/refresh',
  '/api/auth/logout',
]);

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function setOnAuthLost(handler: (() => void) | null): void {
  onAuthLostHandler = handler;
}

export function resetApiAuthState(): void {
  inMemoryAccessToken = null;
  refreshInFlight = null;
  onAuthLostHandler = null;
}

function getApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_BASE_URL as string | undefined;
  return configured ? configured.replace(/\/+$/, '') : '';
}

function stripQuery(path: string): string {
  const idx = path.indexOf('?');
  return idx === -1 ? path : path.slice(0, idx);
}

function isExcludedFromAutoRefresh(path: string): boolean {
  return REFRESH_EXCLUDED_PATHS.has(stripQuery(path));
}

async function parseResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const CROSS_TAB_REFRESH_LOCK_NAME = 'stagecraft-auth-refresh';

export function isCrossTabRefreshSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.locks?.request === 'function'
  );
}

let unsupportedLockWarningLogged = false;

/**
 * Performs a single-flight POST /api/auth/refresh using the HttpOnly cookie.
 *
 * - Within one tab: concurrent callers share the exact same `refreshInFlight` Promise.
 * - Across tabs: the actual network call executes inside the Web Locks API
 *   (`stagecraft-auth-refresh`) and holds the lock until the response is processed,
 *   so the browser updates its shared cookie jar before another tab refreshes.
 * - When Web Locks is unavailable: explicitly skips automatic cross-tab refresh
 *   instead of issuing uncoordinated requests that could trigger family revocation.
 */
export function requestAccessTokenRefresh(): Promise<string | null> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  if (!isCrossTabRefreshSupported()) {
    if (!unsupportedLockWarningLogged) {
      unsupportedLockWarningLogged = true;
      console.warn(
        'Automatic cross-tab token refresh is disabled because the Web Locks API is unavailable in this browser.',
      );
    }
    inMemoryAccessToken = null;
    onAuthLostHandler?.();
    return Promise.resolve(null);
  }

  const pendingRefresh: Promise<string | null> = (async () => {
    try {
      return await navigator.locks.request(
        CROSS_TAB_REFRESH_LOCK_NAME,
        async (): Promise<string | null> => {
          try {
            // Call fetch inside the lock so the browser sends the latest rotated cookie jar.
            const response = await fetch(`${getApiBaseUrl()}/api/auth/refresh`, {
              method: 'POST',
              credentials: 'include',
              headers: {
                Accept: 'application/json',
              },
            });

            const parsed = await parseResponseBody(response);
            if (!response.ok || !parsed || typeof parsed !== 'object') {
              inMemoryAccessToken = null;
              onAuthLostHandler?.();
              return null;
            }

            const data = parsed as Partial<AuthResponse>;
            if (typeof data.accessToken !== 'string' || data.accessToken.length === 0) {
              inMemoryAccessToken = null;
              onAuthLostHandler?.();
              return null;
            }

            inMemoryAccessToken = data.accessToken;
            return data.accessToken;
          } catch {
            inMemoryAccessToken = null;
            onAuthLostHandler?.();
            return null;
          }
        },
      );
    } finally {
      refreshInFlight = null;
    }
  })();

  refreshInFlight = pendingRefresh;
  return pendingRefresh;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  hasRetried = false,
): Promise<T> {
  const url = `${getApiBaseUrl()}${path}`;
  const headers = new Headers(options.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  if (inMemoryAccessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryAccessToken}`);
  }

  const response = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  // Automatically refresh and retry ONCE on 401 for non-auth endpoints.
  if (response.status === 401 && !hasRetried && !isExcludedFromAutoRefresh(path)) {
    const newToken = await requestAccessTokenRefresh();
    if (newToken) {
      const retryHeaders = new Headers(options.headers);
      if (!retryHeaders.has('Accept')) {
        retryHeaders.set('Accept', 'application/json');
      }
      retryHeaders.set('Authorization', `Bearer ${newToken}`);
      return apiFetch<T>(
        path,
        {
          ...options,
          headers: retryHeaders,
        },
        true,
      );
    }
  }

  const parsedBody = await parseResponseBody(response);

  if (!response.ok) {
    const errBody =
      parsedBody && typeof parsedBody === 'object'
        ? (parsedBody as BackendErrorBody)
        : {};
    throw new ApiClientError(
      response.status,
      errBody.error ?? 'HTTP_ERROR',
      errBody.message ?? `Request failed with status ${response.status}.`,
    );
  }

  return parsedBody as T;
}
