import net, { type AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';
import {
  createRateLimitStore,
  InMemorySlidingWindowStore,
  type RateLimitStore,
  type RateLimitStoreMode,
} from '../shared/rate-limiter.js';

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const REAL_REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
const UNREACHABLE_REDIS_URL = 'redis://127.0.0.1:6399';
const REQUIRE_REDIS = process.env.REQUIRE_REDIS === 'true';

let userAToken = '';
let userBToken = '';
let userAId = '';
let userBId = '';

const storesToClose: RateLimitStore[] = [];

function trackStore(store: RateLimitStore): RateLimitStore {
  storesToClose.push(store);
  return store;
}

async function getFreePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function createTcpProxy(targetHost: string, targetPort: number) {
  const sockets = new Set<net.Socket>();
  const proxyServer = net.createServer((downstream) => {
    const upstream = net.connect(targetPort, targetHost);
    sockets.add(downstream);
    sockets.add(upstream);

    downstream.pipe(upstream);
    upstream.pipe(downstream);

    const cleanup = () => {
      sockets.delete(downstream);
      sockets.delete(upstream);
      downstream.destroy();
      upstream.destroy();
    };
    downstream.on('error', cleanup);
    upstream.on('error', cleanup);
    downstream.on('close', cleanup);
    upstream.on('close', cleanup);
  });

  return {
    listen: (port: number) =>
      new Promise<void>((resolve, reject) => {
        proxyServer.once('error', reject);
        proxyServer.listen(port, '127.0.0.1', () => resolve());
      }),
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        sockets.clear();
        if (!proxyServer.listening) {
          resolve();
          return;
        }
        proxyServer.close(() => resolve());
      }),
  };
}

async function waitForMode(
  store: RateLimitStore,
  expected: RateLimitStoreMode,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (store.getMode() === expected) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for rate-limit store mode '${expected}' (got '${store.getMode()}')`);
}

beforeAll(async () => {
  const password = 'RateLimitUser!123';
  const passwordHash = await hashPassword(password);
  const userA = await prisma.user.create({
    data: {
      name: 'Rate Limit A',
      email: `m4-rl-a-${runId}@stagecraft.local`,
      passwordHash,
      role: 'CUSTOMER',
    },
  });
  const userB = await prisma.user.create({
    data: {
      name: 'Rate Limit B',
      email: `m4-rl-b-${runId}@stagecraft.local`,
      passwordHash,
      role: 'CUSTOMER',
    },
  });
  userAId = userA.id;
  userBId = userB.id;

  const loginApp = createApp({
    rateLimitPolicies: { authIp: { limit: 50, windowMs: 60_000 } },
  });
  const resA = await request(loginApp)
    .post('/api/auth/login')
    .send({ email: userA.email, password });
  const resB = await request(loginApp)
    .post('/api/auth/login')
    .send({ email: userB.email, password });
  userAToken = resA.body.accessToken as string;
  userBToken = resB.body.accessToken as string;
});

afterEach(async () => {
  while (storesToClose.length > 0) {
    await storesToClose.pop()!.close();
  }
});

afterAll(async () => {
  await prisma.refreshSession.deleteMany({
    where: { userId: { in: [userAId, userBId] } },
  });
  await prisma.user.deleteMany({
    where: { id: { in: [userAId, userBId] } },
  });
  await disconnectPrisma();
});

describe('M4 Step 4A3 — Redis-backed Sliding-Window Rate Limiting', () => {
  it('allows requests within the window, rejects on overflow, and admits again after expiry', () => {
    let fakeNow = 1_000_000;
    const store = new InMemorySlidingWindowStore({ nowFn: () => fakeNow });

    const r1 = store.consume({ key: 'k1', limit: 2, windowMs: 10_000 });
    expect(r1.allowed).toBe(true);
    expect(r1.remaining).toBe(1);

    fakeNow += 2_000;
    const r2 = store.consume({ key: 'k1', limit: 2, windowMs: 10_000 });
    expect(r2.allowed).toBe(true);
    expect(r2.remaining).toBe(0);

    // 3rd request inside the window is rejected
    fakeNow += 1_000;
    const r3 = store.consume({ key: 'k1', limit: 2, windowMs: 10_000 });
    expect(r3.allowed).toBe(false);
    expect(r3.remaining).toBe(0);
    expect(r3.retryAfterMs).toBe(7_000);

    // Moving past the first request's timestamp frees a slot
    fakeNow += 7_001;
    const r4 = store.consume({ key: 'k1', limit: 2, windowMs: 10_000 });
    expect(r4.allowed).toBe(true);
    expect(r4.remaining).toBe(0);
  });

  it('keeps IP and user keys independent and enforces bounding/cleanup in memory', () => {
    let fakeNow = 10_000;
    const store = new InMemorySlidingWindowStore({ maxKeys: 2, nowFn: () => fakeNow });

    expect(store.consume({ key: 'user:a', limit: 1, windowMs: 5_000 }).allowed).toBe(true);
    expect(store.consume({ key: 'user:a', limit: 1, windowMs: 5_000 }).allowed).toBe(false);
    expect(store.consume({ key: 'user:b', limit: 1, windowMs: 5_000 }).allowed).toBe(true);

    // Adding a 3rd key after expiry evicts old entries cleanly
    fakeNow += 6_000;
    expect(store.consume({ key: 'ip:1', limit: 1, windowMs: 5_000 }).allowed).toBe(true);
    expect(store.consume({ key: 'user:a', limit: 1, windowMs: 5_000 }).allowed).toBe(true);
  });

  it('uses each bucket’s own windowMs for eviction and fails closed when full of active buckets', () => {
    let fakeNow = 100_000;
    const store = new InMemorySlidingWindowStore({ maxKeys: 2, nowFn: () => fakeNow });

    // Bucket 1: 15-minute auth window. Bucket 2: 1-minute hold window.
    expect(store.consume({ key: 'auth:ip:1', limit: 1, windowMs: 15 * 60_000 }).allowed).toBe(true);
    expect(store.consume({ key: 'hold:ip:1', limit: 1, windowMs: 60_000 }).allowed).toBe(true);

    // Advance 2 minutes: 1-minute bucket is expired, 15-minute bucket is STILL active.
    fakeNow += 2 * 60_000;
    // Adding a new key evicts ONLY the expired 1-minute bucket, never the active 15-minute bucket.
    expect(store.consume({ key: 'hold:ip:2', limit: 1, windowMs: 60_000 }).allowed).toBe(true);
    // The 15-minute auth bucket MUST still be enforced!
    expect(store.consume({ key: 'auth:ip:1', limit: 1, windowMs: 15 * 60_000 }).allowed).toBe(false);

    // Store is now full of TWO active buckets:
    //   auth:ip:1 expires at 100_000 + 15*60_000 = 1_000_000 (13m left)
    //   hold:ip:2 expires at 220_000 + 60_000    =   280_000 (60s left)
    // A brand-new key with a 15-minute window MUST fail closed and report the
    // earliest existing bucket's remaining time (60s), NOT its own 15m window.
    const blockedNewKey = store.consume({
      key: 'auth:ip:2',
      limit: 5,
      windowMs: 15 * 60_000,
    });
    expect(blockedNewKey.allowed).toBe(false);
    expect(blockedNewKey.remaining).toBe(0);
    expect(blockedNewKey.retryAfterMs).toBe(60_000);
    expect(blockedNewKey.resetAfterMs).toBe(60_000);

    // Existing active bucket remains intact.
    expect(store.consume({ key: 'auth:ip:1', limit: 1, windowMs: 15 * 60_000 }).allowed).toBe(false);
  });

  it('fails closed with 503 and does not reach the protected route when limiter throws unexpectedly', async () => {
    const throwingStore: RateLimitStore = {
      consume: async () => {
        throw new Error('secret internal redis password leaked here');
      },
      getMode: () => 'memory',
      isReady: () => false,
      connect: async () => 'memory',
      close: async () => {},
    };

    const app = createApp({
      rateLimitStore: throwingStore,
      rateLimitPolicies: { authIp: { limit: 10, windowMs: 60_000 } },
    });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'a@b.com', password: 'Password!123' });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('RATE_LIMITER_UNAVAILABLE');
    expect(JSON.stringify(res.body)).not.toContain('secret');
    expect(JSON.stringify(res.body)).not.toContain('redis');
  });

  it('limits POST /api/auth/* with 429 + Retry-After while leaving GET /api/auth/me unaffected', async () => {
    const store = trackStore(createRateLimitStore());
    const app = createApp({
      rateLimitStore: store,
      rateLimitPolicies: {
        authIp: { limit: 2, windowMs: 60_000 },
      },
    });

    const first = await request(app).post('/api/auth/login').send({ email: 'bad', password: 'x' });
    expect(first.status).toBe(400);
    expect(first.headers['ratelimit-limit']).toBe('2');
    expect(first.headers['ratelimit-remaining']).toBe('1');
    const firstReset = Number(first.headers['ratelimit-reset']);
    // RateLimit-Reset must be relative seconds until reset, NOT an epoch timestamp.
    expect(firstReset).toBeGreaterThanOrEqual(1);
    expect(firstReset).toBeLessThanOrEqual(60);

    const second = await request(app).post('/api/auth/refresh').send({});
    expect(second.status).toBe(401);
    expect(second.headers['ratelimit-remaining']).toBe('0');

    const third = await request(app).post('/api/auth/logout').send({});
    expect(third.status).toBe(429);
    expect(third.body.error).toBe('RATE_LIMIT_EXCEEDED');
    const retryAfter = Number(third.headers['retry-after']);
    const blockedReset = Number(third.headers['ratelimit-reset']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(blockedReset).toBeGreaterThanOrEqual(1);
    expect(blockedReset).toBeLessThanOrEqual(60);
    expect(third.headers['ratelimit-remaining']).toBe('0');

    // GET /api/auth/me must NOT be limited even after POST /api/auth/* is exhausted.
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${userAToken}`);
    expect(me.status).toBe(200);
  });

  it('applies hold IP limiter before auth and per-user limiter after requireAuth/requireRole', async () => {
    const showId = '00000000-0000-4000-8000-000000000001';

    // Case A: per-IP limiter runs BEFORE auth (returns 429 even without Authorization header).
    const ipStore = trackStore(createRateLimitStore());
    const ipApp = createApp({
      rateLimitStore: ipStore,
      rateLimitPolicies: {
        holdIp: { limit: 1, windowMs: 60_000 },
        holdUser: { limit: 10, windowMs: 60_000 },
      },
    });

    const unauthFirst = await request(ipApp).post(`/api/shows/${showId}/holds`).send({});
    expect(unauthFirst.status).toBe(401);

    const unauthSecond = await request(ipApp).post(`/api/shows/${showId}/holds`).send({});
    expect(unauthSecond.status).toBe(429);
    expect(unauthSecond.body.error).toBe('RATE_LIMIT_EXCEEDED');
    expect(Number(unauthSecond.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    // Case B: per-user limiter isolates User A from User B after authentication.
    const userStore = trackStore(createRateLimitStore());
    const userApp = createApp({
      rateLimitStore: userStore,
      rateLimitPolicies: {
        holdIp: { limit: 50, windowMs: 60_000 },
        holdUser: { limit: 1, windowMs: 60_000 },
      },
    });

    const a1 = await request(userApp)
      .post(`/api/shows/${showId}/holds`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({});
    expect(a1.status).toBe(400); // passed auth + user limiter, failed missing Idempotency-Key

    const a2 = await request(userApp)
      .post(`/api/shows/${showId}/holds`)
      .set('Authorization', `Bearer ${userAToken}`)
      .send({});
    expect(a2.status).toBe(429);
    expect(a2.body.error).toBe('RATE_LIMIT_EXCEEDED');

    // User B is unaffected by User A's exhausted quota.
    const b1 = await request(userApp)
      .post(`/api/shows/${showId}/holds`)
      .set('Authorization', `Bearer ${userBToken}`)
      .send({});
    expect(b1.status).toBe(400);

    // Public GET /api/shows/:showId/seats is unaffected.
    const seats = await request(userApp).get(`/api/shows/${showId}/seats`);
    expect(seats.status).toBe(404);
    expect(seats.headers['ratelimit-limit']).toBeUndefined();
  });

  it('leaves /api/health and /api/webhooks/razorpay unaffected by rate limiting', async () => {
    const store = trackStore(createRateLimitStore());
    const app = createApp({
      rateLimitStore: store,
      rateLimitPolicies: {
        authIp: { limit: 1, windowMs: 60_000 },
        holdIp: { limit: 1, windowMs: 60_000 },
        holdUser: { limit: 1, windowMs: 60_000 },
      },
    });

    for (let i = 0; i < 4; i += 1) {
      const h = await request(app).get('/api/health');
      expect(h.status).toBe(200);
      expect(h.headers['ratelimit-limit']).toBeUndefined();

      const w = await request(app)
        .post('/api/webhooks/razorpay')
        .set('Content-Type', 'application/json')
        .send('{"event":"payment.captured"}');
      // 400 (missing event id/signature) or 500 (unconfigured secret), never 429.
      expect(w.status).not.toBe(429);
      expect(w.headers['ratelimit-limit']).toBeUndefined();
    }
  });

  it('falls back to in-memory limiting when Redis is unavailable and logs warning only once', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const store = trackStore(
        createRateLimitStore({
          redisUrl: UNREACHABLE_REDIS_URL,
          connectTimeoutMs: 250,
          retryBaseMs: 60_000,
        }),
      );

      expect(await store.connect()).toBe('memory');
      expect(store.getMode()).toBe('memory');

      const r1 = await store.consume({ key: 'fb-key', limit: 2, windowMs: 60_000 });
      const r2 = await store.consume({ key: 'fb-key', limit: 2, windowMs: 60_000 });
      const r3 = await store.consume({ key: 'fb-key', limit: 2, windowMs: 60_000 });

      expect(r1.allowed).toBe(true);
      expect(r2.allowed).toBe(true);
      expect(r3.allowed).toBe(false);

      const fallbackWarnings = warnSpy.mock.calls.filter((args) =>
        String(args[0]).includes('[rate-limit] Redis unavailable'),
      );
      expect(fallbackWarnings).toHaveLength(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('shares sliding-window limits across two separate limiter instances via real Redis and handles same-ms bursts', async (ctx) => {
    const prefix = `rl-test:${runId}:`;
    const store1 = trackStore(
      createRateLimitStore({ redisUrl: REAL_REDIS_URL, keyPrefix: prefix, connectTimeoutMs: 1_000 }),
    );
    const store2 = trackStore(
      createRateLimitStore({ redisUrl: REAL_REDIS_URL, keyPrefix: prefix, connectTimeoutMs: 1_000 }),
    );

    const [mode1, mode2] = await Promise.all([store1.connect(), store2.connect()]);
    if (mode1 !== 'redis' || mode2 !== 'redis') {
      if (REQUIRE_REDIS) {
        throw new Error(
          `Redis is required for rate-limit integration tests (mode1=${mode1}, mode2=${mode2}).`,
        );
      }
      ctx.skip();
      return;
    }

    // Two instances share ONE quota of 3 across the same fixed timestamp (same millisecond members!).
    let fakeNow = Date.now();
    const fixedStore1 = trackStore(
      createRateLimitStore({
        redisUrl: REAL_REDIS_URL,
        keyPrefix: prefix,
        connectTimeoutMs: 1_000,
        nowFn: () => fakeNow,
      }),
    );
    const fixedStore2 = trackStore(
      createRateLimitStore({
        redisUrl: REAL_REDIS_URL,
        keyPrefix: prefix,
        connectTimeoutMs: 1_000,
        nowFn: () => fakeNow,
      }),
    );
    await Promise.all([fixedStore1.connect(), fixedStore2.connect()]);

    const results = await Promise.all([
      fixedStore1.consume({ key: 'shared', limit: 3, windowMs: 10_000 }),
      fixedStore2.consume({ key: 'shared', limit: 3, windowMs: 10_000 }),
      fixedStore1.consume({ key: 'shared', limit: 3, windowMs: 10_000 }),
      fixedStore2.consume({ key: 'shared', limit: 3, windowMs: 10_000 }),
      fixedStore1.consume({ key: 'shared', limit: 3, windowMs: 10_000 }),
    ]);

    const allowedCount = results.filter((r) => r.allowed).length;
    const deniedCount = results.filter((r) => !r.allowed).length;
    expect(allowedCount).toBe(3);
    expect(deniedCount).toBe(2);

    // Advance past the window -> Redis removes expired entries and admits again.
    fakeNow += 10_001;
    const afterWindow = await fixedStore2.consume({ key: 'shared', limit: 3, windowMs: 10_000 });
    expect(afterWindow.allowed).toBe(true);
    expect(afterWindow.remaining).toBe(2);
  });

  it('automatically transitions back to Redis when Redis becomes available after startup', async (ctx) => {
    const parsed = new URL(REAL_REDIS_URL);
    const targetHost = parsed.hostname;
    const targetPort = Number(parsed.port || 6379);

    const probe = trackStore(
      createRateLimitStore({ redisUrl: REAL_REDIS_URL, connectTimeoutMs: 1_000 }),
    );
    if ((await probe.connect()) !== 'redis') {
      if (REQUIRE_REDIS) {
        throw new Error('Redis is required for rate-limit recovery test.');
      }
      ctx.skip();
      return;
    }

    const proxyPort = await getFreePort();
    const proxy = createTcpProxy(targetHost, targetPort);
    const store = createRateLimitStore({
      redisUrl: `redis://127.0.0.1:${proxyPort}`,
      keyPrefix: `rl-rec:${runId}:`,
      connectTimeoutMs: 250,
      retryBaseMs: 100,
      retryMaxMs: 250,
    });

    try {
      // Starts in memory fallback while proxy port is closed.
      expect(await store.connect()).toBe('memory');
      expect(store.getMode()).toBe('memory');
      expect((await store.consume({ key: 'k', limit: 2, windowMs: 5_000 })).allowed).toBe(true);

      // Bring proxy online forwarding to real Redis.
      await proxy.listen(proxyPort);
      await waitForMode(store, 'redis', 5_000);
      expect(store.getMode()).toBe('redis');

      const postRecovery = await store.consume({ key: 'k', limit: 2, windowMs: 5_000 });
      expect(postRecovery.allowed).toBe(true);
    } finally {
      await store.close();
      await proxy.close();
    }
  });

  it('switches to memory on runtime Redis interruption, keeps limiting, and recovers automatically', async (ctx) => {
    const parsed = new URL(REAL_REDIS_URL);
    const targetHost = parsed.hostname;
    const targetPort = Number(parsed.port || 6379);

    const probe = trackStore(
      createRateLimitStore({ redisUrl: REAL_REDIS_URL, connectTimeoutMs: 1_000 }),
    );
    if ((await probe.connect()) !== 'redis') {
      if (REQUIRE_REDIS) {
        throw new Error('Redis is required for runtime disconnect/recovery test.');
      }
      ctx.skip();
      return;
    }

    const proxyPort = await getFreePort();
    let proxy = createTcpProxy(targetHost, targetPort);
    await proxy.listen(proxyPort);

    const store = createRateLimitStore({
      redisUrl: `redis://127.0.0.1:${proxyPort}`,
      keyPrefix: `rl-drop:${runId}:`,
      connectTimeoutMs: 250,
      retryBaseMs: 100,
      retryMaxMs: 250,
    });

    try {
      // 1. Connect successfully to Redis via proxy.
      expect(await store.connect()).toBe('redis');
      expect(store.getMode()).toBe('redis');
      expect((await store.consume({ key: 'k', limit: 2, windowMs: 30_000 })).allowed).toBe(true);

      // 2. Interrupt Redis by tearing down the proxy.
      await proxy.close();
      await waitForMode(store, 'memory', 5_000);
      expect(store.getMode()).toBe('memory');

      // 3. Memory fallback continues enforcing limits while Redis is down.
      expect((await store.consume({ key: 'fb', limit: 1, windowMs: 30_000 })).allowed).toBe(true);
      expect((await store.consume({ key: 'fb', limit: 1, windowMs: 30_000 })).allowed).toBe(false);

      // 4. Restore Redis proxy and verify automatic recovery back to Redis.
      proxy = createTcpProxy(targetHost, targetPort);
      await proxy.listen(proxyPort);
      await waitForMode(store, 'redis', 5_000);
      expect(store.getMode()).toBe('redis');

      expect((await store.consume({ key: 'post', limit: 1, windowMs: 30_000 })).allowed).toBe(true);
    } finally {
      await store.close();
      await proxy.close();
    }
  });
});
