import http from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { disconnectPrisma } from './config/prisma.js';
import {
  startHoldExpiryWorker,
  type HoldExpiryWorkerHandle,
} from './modules/bookings/hold-expiry-worker.service.js';
import {
  startRefundRecoveryWorker,
  type RefundWorkerHandle,
} from './modules/payments/refund-worker.service.js';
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

let holdExpiryWorker: HoldExpiryWorkerHandle | null = null;
let refundWorker: RefundWorkerHandle | null = null;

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

  // Opt-in single-service mode (e.g. Render Free portfolio deployment) runs both
  // PostgreSQL-locked workers alongside the API, reusing the existing Socket.IO publisher.
  if (env.ENABLE_EMBEDDED_WORKERS) {
    holdExpiryWorker = startHoldExpiryWorker({
      pollIntervalMs: 15_000,
      batchSize: 50,
      seatEventPublisher: publisherRef.current,
      onBatch(summary) {
        if (summary.scanned > 0) {
          console.log('[embedded:hold-expiry-worker] batch completed:', summary);
        }
      },
      onBookingError({ bookingId, message }) {
        console.error(
          `[embedded:hold-expiry-worker] booking failed (bookingId=${bookingId}): ${message}`,
        );
      },
      onError(error) {
        console.error(
          '[embedded:hold-expiry-worker] batch error:',
          error instanceof Error ? error.message : error,
        );
      },
    });
    refundWorker = startRefundRecoveryWorker({
      pollIntervalMs: 30_000,
      batchSize: 10,
      onBatch(summary) {
        if (summary.scanned > 0) {
          console.log('[embedded:refund-worker] batch completed:', summary);
        }
      },
      onError(error) {
        console.error(
          '[embedded:refund-worker] batch error:',
          error instanceof Error ? error.message : error,
        );
      },
    });
    console.log('[startup] Embedded hold-expiry and refund-recovery workers started.');
  }

  // Honor Render's dynamically injected PORT when present, falling back to API_PORT.
  const listenPort =
    process.env.PORT && /^\d+$/.test(process.env.PORT.trim())
      ? Number.parseInt(process.env.PORT.trim(), 10)
      : env.API_PORT;

  server.listen(listenPort, '0.0.0.0', () => {
    console.log(
      `@stagecraft/api listening on http://0.0.0.0:${listenPort} (realtimeAdapter=${realtime.getAdapterMode()}, rateLimitStore=${rateLimitStore.getMode()}, serveStaticWeb=${env.SERVE_STATIC_WEB}, embeddedWorkers=${env.ENABLE_EMBEDDED_WORKERS})`,
    );
  });
}

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\nReceived ${signal}. Shutting down gracefully...`);

  if (holdExpiryWorker || refundWorker) {
    await Promise.allSettled([
      holdExpiryWorker?.stop(),
      refundWorker?.stop(),
    ]);
    console.log('Embedded workers stopped.');
  }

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
