import { Router } from 'express';
import { env } from '../../config/env.js';
import { prisma } from '../../config/prisma.js';

export interface ReadinessStatus {
  realtimeAdapter: string;
  realtimeRedisReady: boolean;
  rateLimitStore: string;
  rateLimitRedisReady: boolean;
}

export interface CreateHealthRouterOptions {
  getReadiness?: () => ReadinessStatus;
  checkDatabase?: () => Promise<boolean>;
  nodeEnv?: 'development' | 'test' | 'production';
}

export function createHealthRouter(options: CreateHealthRouterOptions = {}) {
  const router = Router();

  router.get('/', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: '@stagecraft/api',
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/db', async (_req, res) => {
    try {
      const result = await prisma.$queryRaw<Array<{ ok: number; db_time: Date }>>`
        SELECT 1 AS ok, NOW() AS db_time
      `;

      const row = result[0];
      res.status(200).json({
        status: 'ok',
        database: 'connected',
        ok: row?.ok ?? 1,
        dbTime: row?.db_time ?? null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Database connection failed';
      res.status(503).json({
        status: 'error',
        database: 'unreachable',
        message,
      });
    }
  });

  router.get('/ready', async (_req, res) => {
    const mode = options.nodeEnv ?? env.NODE_ENV;
    const readiness = options.getReadiness?.();

    let dbConnected = false;
    try {
      if (options.checkDatabase) {
        dbConnected = await options.checkDatabase();
      } else {
        await prisma.$queryRaw`SELECT 1 AS ok`;
        dbConnected = true;
      }
    } catch {
      dbConnected = false;
    }

    const requireRedis = mode === 'production';
    const redisReady =
      !requireRedis ||
      (readiness?.realtimeRedisReady === true && readiness?.rateLimitRedisReady === true);

    if (!dbConnected || !redisReady) {
      res.status(503).json({
        status: 'error',
        database: dbConnected ? 'connected' : 'unreachable',
        realtimeAdapter: readiness?.realtimeAdapter ?? 'unknown',
        realtimeRedisReady: readiness?.realtimeRedisReady ?? false,
        rateLimitStore: readiness?.rateLimitStore ?? 'unknown',
        rateLimitRedisReady: readiness?.rateLimitRedisReady ?? false,
        message: !dbConnected
          ? 'Database is unreachable.'
          : 'Redis is required in production and is not connected.',
      });
      return;
    }

    res.status(200).json({
      status: 'ok',
      database: 'connected',
      realtimeAdapter: readiness?.realtimeAdapter ?? 'unknown',
      realtimeRedisReady: readiness?.realtimeRedisReady ?? false,
      rateLimitStore: readiness?.rateLimitStore ?? 'unknown',
      rateLimitRedisReady: readiness?.rateLimitRedisReady ?? false,
    });
  });

  return router;
}

export const healthRouter = createHealthRouter();
