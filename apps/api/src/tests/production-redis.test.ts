import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { envSchema } from '../config/env.js';
import {
  createRealtimeServer,
  type RealtimeServerHandle,
} from '../modules/realtime/realtime.server.js';
import { createRateLimitStore, type RateLimitStore } from '../shared/rate-limiter.js';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/stagecraft?schema=public',
  JWT_ACCESS_SECRET: 'test-secret-that-is-at-least-32-characters-long',
};

const REAL_REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
const REQUIRE_REDIS = process.env.REQUIRE_REDIS === 'true';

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

async function waitForCondition(
  predicate: () => boolean,
  description: string,
  timeoutMs = 8_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for: ${description}`);
}

const activeStores: RateLimitStore[] = [];
const activeRealtime: RealtimeServerHandle[] = [];
const activeHttpServers: http.Server[] = [];
const activeProxies: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.allSettled(activeRealtime.splice(0).map((rt) => rt.close()));
  await Promise.allSettled(activeStores.splice(0).map((s) => s.close()));
  await Promise.allSettled(
    activeHttpServers.splice(0).map(
      (srv) =>
        new Promise<void>((resolve) => {
          if (!srv.listening) {
            resolve();
            return;
          }
          srv.close(() => resolve());
        }),
    ),
  );
  await Promise.allSettled(activeProxies.splice(0).map((p) => p.close()));
});

describe('M7.3B — Strict production Redis validation, fail-closed limiting, and live readiness', () => {
  it('allows missing REDIS_URL in development and test environments', () => {
    expect(envSchema.safeParse({ ...BASE_ENV, NODE_ENV: 'development' }).success).toBe(true);
    expect(envSchema.safeParse({ ...BASE_ENV, NODE_ENV: 'test' }).success).toBe(true);
  });

  it('requires a valid redis:// or rediss:// REDIS_URL in production', () => {
    expect(envSchema.safeParse({ ...BASE_ENV, NODE_ENV: 'production' }).success).toBe(false);
    expect(
      envSchema.safeParse({ ...BASE_ENV, NODE_ENV: 'production', REDIS_URL: '   ' }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({ ...BASE_ENV, NODE_ENV: 'production', REDIS_URL: 'http://redis:6379' })
        .success,
    ).toBe(false);
    expect(
      envSchema.safeParse({ ...BASE_ENV, NODE_ENV: 'production', REDIS_URL: 'not-a-url' }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        ...BASE_ENV,
        NODE_ENV: 'production',
        REDIS_URL: 'redis://:secret@redis:6379',
      }).success,
    ).toBe(true);
    expect(
      envSchema.safeParse({
        ...BASE_ENV,
        NODE_ENV: 'production',
        REDIS_URL: 'rediss://default:secret@redis.example.com:6380',
      }).success,
    ).toBe(true);
  });

  it('returns 503 on /api/health/ready when the database check fails', async () => {
    const app = createApp({
      nodeEnv: 'production',
      checkDatabase: async () => false,
      getReadiness: () => ({
        realtimeAdapter: 'redis',
        realtimeRedisReady: true,
        rateLimitStore: 'redis',
        rateLimitRedisReady: true,
      }),
    });

    const res = await request(app).get('/api/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.database).toBe('unreachable');
  });

  it('tracks live Redis disconnect/reconnect on both realtime and fail-closed rate limiter via real Redis TCP proxy', async (ctx) => {
    const redisParsed = new URL(REAL_REDIS_URL);
    const redisHost = redisParsed.hostname || '127.0.0.1';
    const redisPort = Number(redisParsed.port || '6379');

    // Check real Redis reachability first (match realtime.test.ts / rate-limit.test.ts convention).
    const probe = createRateLimitStore({ redisUrl: REAL_REDIS_URL, connectTimeoutMs: 1_500 });
    activeStores.push(probe);
    const probeMode = await probe.connect();
    await probe.close();
    if (probeMode !== 'redis') {
      if (REQUIRE_REDIS) {
        throw new Error(`REQUIRE_REDIS=true but real Redis is unreachable at ${REAL_REDIS_URL}`);
      }
      ctx.skip('Real Redis is unavailable in this environment.');
      return;
    }

    const proxyPort = await getFreePort();
    const proxy = createTcpProxy(redisHost, redisPort);
    activeProxies.push(proxy);
    await proxy.listen(proxyPort);
    const proxiedRedisUrl = `redis://127.0.0.1:${proxyPort}`;

    const rateLimitStore = createRateLimitStore({
      redisUrl: proxiedRedisUrl,
      keyPrefix: `rl:m73b:${Date.now()}:`,
      requireRedis: true,
      connectTimeoutMs: 1_500,
      retryBaseMs: 100,
      retryMaxMs: 300,
    });
    activeStores.push(rateLimitStore);

    const realtimeRef: { current?: RealtimeServerHandle } = {};
    const app = createApp({
      nodeEnv: 'production',
      rateLimitStore,
      rateLimitPolicies: {
        authIp: { limit: 10, windowMs: 60_000 },
      },
      getReadiness: () => ({
        realtimeAdapter: realtimeRef.current?.getAdapterMode() ?? 'local',
        realtimeRedisReady: realtimeRef.current?.isRedisReady() ?? false,
        rateLimitStore: rateLimitStore.getMode(),
        rateLimitRedisReady: rateLimitStore.isReady(),
      }),
    });
    const httpServer = http.createServer(app);
    activeHttpServers.push(httpServer);
    const realtime = createRealtimeServer(httpServer, {
      redisUrl: proxiedRedisUrl,
      redisConnectTimeoutMs: 1_500,
      redisRetryBaseMs: 100,
      redisRetryMaxMs: 300,
    });
    realtimeRef.current = realtime;
    activeRealtime.push(realtime);

    await Promise.all([realtime.connectRedis(), rateLimitStore.connect()]);
    expect(realtime.isRedisReady()).toBe(true);
    expect(rateLimitStore.isReady()).toBe(true);

    // 1. Healthy baseline: /api/health/ready returns 200 and login is not rejected with 503.
    const healthyReady = await request(app).get('/api/health/ready');
    expect(healthyReady.status).toBe(200);
    expect(healthyReady.body.realtimeRedisReady).toBe(true);
    expect(healthyReady.body.rateLimitRedisReady).toBe(true);

    const allowedBefore = await request(app).post('/api/auth/login').send({});
    expect(allowedBefore.status).not.toBe(503);

    // 2. Disconnect Redis by shutting down the TCP proxy.
    await proxy.close();
    await waitForCondition(
      () => !realtime.isRedisReady() && !rateLimitStore.isReady(),
      'both realtime and rateLimitStore to report Redis not ready after disconnect',
    );

    // /api/health/ready MUST return 503 while disconnected.
    const disconnectedReady = await request(app).get('/api/health/ready');
    expect(disconnectedReady.status).toBe(503);
    expect(disconnectedReady.body.realtimeRedisReady).toBe(false);
    expect(disconnectedReady.body.rateLimitRedisReady).toBe(false);

    // Fail-closed production rate limiter MUST return 503 RATE_LIMITER_UNAVAILABLE (not memory fallback).
    const failClosedRes = await request(app).post('/api/auth/login').send({});
    expect(failClosedRes.status).toBe(503);
    expect(failClosedRes.body.error).toBe('RATE_LIMITER_UNAVAILABLE');

    // 3. Restore the TCP proxy and verify genuine automatic recovery.
    const restoredProxy = createTcpProxy(redisHost, redisPort);
    activeProxies.push(restoredProxy);
    await restoredProxy.listen(proxyPort);

    await waitForCondition(
      () => realtime.isRedisReady() && rateLimitStore.isReady(),
      'both realtime and rateLimitStore to recover Redis readiness after reconnect',
      10_000,
    );

    const recoveredReady = await request(app).get('/api/health/ready');
    expect(recoveredReady.status).toBe(200);
    expect(recoveredReady.body.realtimeRedisReady).toBe(true);
    expect(recoveredReady.body.rateLimitRedisReady).toBe(true);

    const allowedAfter = await request(app).post('/api/auth/login').send({});
    expect(allowedAfter.status).not.toBe(503);
  });
});
