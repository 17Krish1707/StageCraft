import { Router } from 'express';
import { prisma } from '../../config/prisma.js';

export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    service: '@stagecraft/api',
    timestamp: new Date().toISOString(),
  });
});

healthRouter.get('/db', async (_req, res) => {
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
