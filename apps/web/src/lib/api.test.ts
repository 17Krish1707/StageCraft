import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSafeReturnPath } from '../features/auth/safeReturnPath';
import {
  apiFetch,
  ApiClientError,
  CROSS_TAB_REFRESH_LOCK_NAME,
  getAccessToken,
  isCrossTabRefreshSupported,
  requestAccessTokenRefresh,
  resetApiAuthState,
  setAccessToken,
  setOnAuthLost,
} from './api';
import { loginCustomerApi, logoutCustomerApi, registerCustomerApi } from './authApi';
import { notifyAuthEvent, subscribeAuthEvents, type AuthSyncEvent } from './authSync';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Deterministic FIFO exclusive Web Locks mock shared across simulated tabs.
 */
function createSharedLocksMock() {
  const queues = new Map<string, Promise<void>>();

  return {
    request: vi.fn(async <T>(name: string, callback: () => Promise<T>): Promise<T> => {
      const previous = queues.get(name) ?? Promise.resolve();
      let release!: () => void;
      const current = new Promise<void>((resolve) => {
        release = resolve;
      });
      queues.set(name, previous.then(() => current));

      await previous;
      try {
        return await callback();
      } finally {
        release();
      }
    }),
  };
}

/**
 * Minimal BroadcastChannel mock connecting multiple simulated tabs in memory.
 */
function installBroadcastChannelMock() {
  const channels = new Map<string, Set<MockBroadcastChannel>>();

  class MockBroadcastChannel {
    private readonly name: string;
    private readonly listeners = new Set<(event: MessageEvent<unknown>) => void>();

    constructor(name: string) {
      this.name = name;
      let group = channels.get(name);
      if (!group) {
        group = new Set();
        channels.set(name, group);
      }
      group.add(this);
    }

    addEventListener(type: string, listener: (event: MessageEvent<unknown>) => void) {
      if (type === 'message') {
        this.listeners.add(listener);
      }
    }

    removeEventListener(type: string, listener: (event: MessageEvent<unknown>) => void) {
      if (type === 'message') {
        this.listeners.delete(listener);
      }
    }

    postMessage(data: unknown) {
      const group = channels.get(this.name);
      if (!group) return;
      for (const peer of group) {
        if (peer === this) continue;
        const evt = new MessageEvent('message', { data });
        for (const listener of peer.listeners) {
          listener(evt);
        }
      }
    }

    close() {
      channels.get(this.name)?.delete(this);
      this.listeners.clear();
    }
  }

  vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);
  return { channels };
}

function stubNavigatorLocks(locks: { request: ReturnType<typeof createSharedLocksMock>['request'] } | undefined) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: locks ? { locks } : {},
  });
}

describe('Frontend API client, single-flight refresh & cross-tab coordination', () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  beforeEach(() => {
    resetApiAuthState();
    stubNavigatorLocks(createSharedLocksMock());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetApiAuthState();
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator);
    }
  });

  it('attaches in-memory access token and credentials: include without web storage', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        jsonResponse({ user: { id: 'u1', email: 'a@b.com', name: 'A', role: 'CUSTOMER', createdAt: '' } }),
      );

    setAccessToken('jwt-in-memory');
    await apiFetch('/api/auth/me');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.credentials).toBe('include');
    expect((init?.headers as Headers).get('Authorization')).toBe('Bearer jwt-in-memory');
  });

  it('registers, logs in, and logs out using the exact backend contracts', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse(
          {
            accessToken: 'reg-token',
            tokenType: 'Bearer',
            expiresIn: '15m',
            user: { id: 'u1', email: 'new@stagecraft.in', name: 'New User', role: 'CUSTOMER', createdAt: '' },
          },
          201,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          accessToken: 'login-token',
          tokenType: 'Bearer',
          expiresIn: '15m',
          user: { id: 'u1', email: 'new@stagecraft.in', name: 'New User', role: 'CUSTOMER', createdAt: '' },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ loggedOut: true }));

    const reg = await registerCustomerApi({
      name: 'New User',
      email: 'new@stagecraft.in',
      password: 'Password!123',
    });
    expect(reg.accessToken).toBe('reg-token');
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).not.toHaveProperty('role');

    const login = await loginCustomerApi({
      email: 'new@stagecraft.in',
      password: 'Password!123',
    });
    expect(login.accessToken).toBe('login-token');

    const logout = await logoutCustomerApi();
    expect(logout.loggedOut).toBe(true);
  });

  it('shares a single /api/auth/refresh request across concurrent 401 responses within one tab', async () => {
    setAccessToken('expired-token');

    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    let refreshStarted!: () => void;
    const refreshStartedPromise = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });

    let refreshCalls = 0;
    let protectedACalls = 0;
    let protectedBCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('Authorization');

      if (url.endsWith('/api/auth/refresh')) {
        refreshCalls += 1;
        refreshStarted();
        await refreshGate;
        return jsonResponse({ accessToken: 'fresh-token' });
      }

      if (url.endsWith('/api/bookings/me')) {
        protectedACalls += 1;
        if (auth === 'Bearer fresh-token') {
          return jsonResponse({ bookings: [] });
        }
        return jsonResponse({ error: 'TOKEN_EXPIRED', message: 'Expired' }, 401);
      }

      if (url.endsWith('/api/auth/me')) {
        protectedBCalls += 1;
        if (auth === 'Bearer fresh-token') {
          return jsonResponse({ user: { id: 'u1' } });
        }
        return jsonResponse({ error: 'TOKEN_EXPIRED', message: 'Expired' }, 401);
      }

      return jsonResponse({}, 404);
    });

    const pA = apiFetch<{ bookings: unknown[] }>('/api/bookings/me');
    const pB = apiFetch<{ user: { id: string } }>('/api/auth/me');

    await refreshStartedPromise;
    expect(refreshCalls).toBe(1);

    releaseRefresh();
    const [resA, resB] = await Promise.all([pA, pB]);

    expect(refreshCalls).toBe(1);
    expect(protectedACalls).toBe(2);
    expect(protectedBCalls).toBe(2);
    expect(resA).toEqual({ bookings: [] });
    expect(resB).toEqual({ user: { id: 'u1' } });
    expect(getAccessToken()).toBe('fresh-token');
  });

  it('serializes simultaneous refreshes across two simulated tabs so the second tab sends the rotated cookie', async () => {
    const sharedLocks = createSharedLocksMock();
    stubNavigatorLocks(sharedLocks);

    // Load two independent module instances to simulate two separate browser tab runtimes.
    vi.resetModules();
    const tabA = await import('./api');
    vi.resetModules();
    const tabB = await import('./api');

    let cookieJar = 'R1';
    const seenCookies: string[] = [];
    let releaseTabA!: () => void;
    const tabAGate = new Promise<void>((resolve) => {
      releaseTabA = resolve;
    });
    let tabAStarted!: () => void;
    const tabAStartedPromise = new Promise<void>((resolve) => {
      tabAStarted = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/auth/refresh')) {
        const sentCookie = cookieJar;
        seenCookies.push(sentCookie);
        if (sentCookie === 'R1') {
          tabAStarted();
          await tabAGate;
          cookieJar = 'R2';
          return jsonResponse({ accessToken: 'access-from-R1' });
        }
        if (sentCookie === 'R2') {
          cookieJar = 'R3';
          return jsonResponse({ accessToken: 'access-from-R2' });
        }
        return jsonResponse({ error: 'REFRESH_TOKEN_REUSED' }, 401);
      }
      return jsonResponse({}, 404);
    });

    const pA = tabA.requestAccessTokenRefresh();
    const pB = tabB.requestAccessTokenRefresh();

    // Tab A holds the lock; Tab B must NOT have called fetch yet.
    await tabAStartedPromise;
    expect(seenCookies).toEqual(['R1']);
    expect(sharedLocks.request).toHaveBeenCalledWith(
      CROSS_TAB_REFRESH_LOCK_NAME,
      expect.any(Function),
    );

    releaseTabA();
    const [tokenA, tokenB] = await Promise.all([pA, pB]);

    expect(seenCookies).toEqual(['R1', 'R2']);
    expect(tokenA).toBe('access-from-R1');
    expect(tokenB).toBe('access-from-R2');
    expect(cookieJar).toBe('R3');
  });

  it('releases the cross-tab lock when refresh fails so subsequent refreshes can proceed', async () => {
    const sharedLocks = createSharedLocksMock();
    stubNavigatorLocks(sharedLocks);

    const onAuthLost = vi.fn();
    setAccessToken('stale-token');
    setOnAuthLost(onAuthLost);

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ error: 'EXPIRED' }, 401))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'recovered-token' }, 200));

    const first = await requestAccessTokenRefresh();
    expect(first).toBeNull();
    expect(getAccessToken()).toBeNull();
    expect(onAuthLost).toHaveBeenCalledTimes(1);

    // Lock was cleanly released -> next refresh succeeds.
    const second = await requestAccessTokenRefresh();
    expect(second).toBe('recovered-token');
    expect(getAccessToken()).toBe('recovered-token');
  });

  it('synchronizes LOGOUT and AUTH_CHANGED signals across tabs via BroadcastChannel without tokens', () => {
    const { channels } = installBroadcastChannelMock();
    const receivedByTabB: AuthSyncEvent[] = [];

    const unsubscribeTabB = subscribeAuthEvents((event) => {
      receivedByTabB.push(event);
    });

    notifyAuthEvent('AUTH_CHANGED');
    notifyAuthEvent('LOGOUT');

    expect(receivedByTabB).toEqual([{ type: 'AUTH_CHANGED' }, { type: 'LOGOUT' }]);
    for (const evt of receivedByTabB) {
      expect(Object.keys(evt)).toEqual(['type']);
    }

    unsubscribeTabB();
    expect(channels.get('stagecraft-auth')?.size ?? 0).toBe(0);
  });

  it('explicitly refuses uncoordinated refresh when Web Locks API is unavailable', async () => {
    stubNavigatorLocks(undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const onAuthLost = vi.fn();

    setAccessToken('some-token');
    setOnAuthLost(onAuthLost);

    expect(isCrossTabRefreshSupported()).toBe(false);
    const token = await requestAccessTokenRefresh();

    expect(token).toBeNull();
    expect(getAccessToken()).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(onAuthLost).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('does not auto-refresh on auth endpoints and never retries a protected endpoint more than once', async () => {
    let refreshCalls = 0;
    let meCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/auth/login')) {
        return jsonResponse({ error: 'INVALID_CREDENTIALS', message: 'Invalid' }, 401);
      }
      if (url.endsWith('/api/auth/refresh')) {
        refreshCalls += 1;
        return jsonResponse({ accessToken: 'still-invalid-token' });
      }
      if (url.endsWith('/api/auth/me')) {
        meCalls += 1;
        return jsonResponse({ error: 'UNAUTHORIZED', message: 'Unauthorized' }, 401);
      }
      return jsonResponse({}, 404);
    });

    await expect(
      loginCustomerApi({ email: 'bad@example.com', password: 'wrong' }),
    ).rejects.toBeInstanceOf(ApiClientError);
    expect(refreshCalls).toBe(0);

    await expect(apiFetch('/api/auth/me')).rejects.toBeInstanceOf(ApiClientError);
    expect(refreshCalls).toBe(1);
    expect(meCalls).toBe(2);
  });

  it('validates safe same-origin return paths to prevent open redirects', () => {
    expect(getSafeReturnPath({ from: '/events/jazz/shows/123/seats' })).toBe(
      '/events/jazz/shows/123/seats',
    );
    expect(getSafeReturnPath({ from: 'https://evil.example.com' })).toBe('/');
    expect(getSafeReturnPath({ from: '//evil.example.com' })).toBe('/');
    expect(getSafeReturnPath({ from: '/login' })).toBe('/');
    expect(getSafeReturnPath({ from: '/register' })).toBe('/');
    expect(getSafeReturnPath(null)).toBe('/');
  });
});
