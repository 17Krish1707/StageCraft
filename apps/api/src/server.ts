import http from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { disconnectPrisma } from './config/prisma.js';
import { createRealtimeServer } from './modules/realtime/realtime.server.js';
import {
  createSocketIOSeatEventPublisher,
  NOOP_SEAT_EVENT_PUBLISHER,
  type SeatEventPublisher,
} from './modules/realtime/seat-events.publisher.js';
import { createRateLimitStore } from './shared/rate-limiter.js';

const publisherRef: { current: SeatEventPublisher } = {
  current: NOOP_SEAT_EVENT_PUBLISHER,
};
const rateLimitStore = createRateLimitStore({
  redisUrl: env.REDIS_URL,
});
const app = createApp({
  seatEventPublisher: {
    publishSeatsUpdated: (showtimeId) => publisherRef.current.publishSeatsUpdated(showtimeId),
  },
  rateLimitStore,
  getReadiness: () => ({
    realtimeAdapter: realtime.getAdapterMode(),
    realtimeRedisReady: realtime.isRedisReady(),
    rateLimitStore: rateLimitStore.getMode(),
    rateLimitRedisReady: rateLimitStore.isReady(),
  }),
});
const server = http.createServer(app);
const realtime = createRealtimeServer(server);
publisherRef.current = createSocketIOSeatEventPublisher(realtime.io);

async function start(): Promise<void> {
  await Promise.all([realtime.connectRedis(), rateLimitStore.connect()]);

  if (
    env.NODE_ENV === 'production' &&
    (!realtime.isRedisReady() || !rateLimitStore.isReady())
  ) {
    console.error(
      `[startup] Fatal: Redis is required in production (realtimeAdapter=${realtime.getAdapterMode()}, realtimeRedisReady=${realtime.isRedisReady()}, rateLimitStore=${rateLimitStore.getMode()}, rateLimitRedisReady=${rateLimitStore.isReady()}). Refusing to start in degraded in-memory mode.`,
    );
    await Promise.allSettled([realtime.close(), rateLimitStore.close(), disconnectPrisma()]);
    process.exit(1);
  }

  server.listen(env.API_PORT, () => {
    console.log(
      `@stagecraft/api listening on http://localhost:${env.API_PORT} (realtimeAdapter=${realtime.getAdapterMode()}, rateLimitStore=${rateLimitStore.getMode()})`,
    );
  });
}

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\nReceived ${signal}. Shutting down gracefully...`);

  try {
    await realtime.close();
    console.log('Socket.IO and Redis adapter closed.');
  } catch (rtError) {
    console.error('Error closing realtime server:', rtError);
    process.exitCode = 1;
  }

  await new Promise<void>((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close((closeError) => {
      if (closeError) {
        console.error('Error closing HTTP server:', closeError);
        process.exitCode = 1;
      }
      resolve();
    });
  });

  // Close the shared Redis rate limiter only AFTER the HTTP server has stopped
  // accepting requests and in-flight HTTP requests have completed.
  try {
    await rateLimitStore.close();
    console.log('Rate limiter store closed.');
  } catch (rlError) {
    console.error('Error closing rate limiter store:', rlError);
    process.exitCode = 1;
  }

  try {
    await disconnectPrisma();
    console.log('PostgreSQL connection pool closed.');
    process.exit(process.exitCode ?? 0);
  } catch (dbError) {
    console.error('Error disconnecting Prisma:', dbError);
    process.exit(1);
  }
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

void start();
