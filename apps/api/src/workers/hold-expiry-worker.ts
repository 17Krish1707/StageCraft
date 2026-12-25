import { env } from '../config/env.js';
import { disconnectPrisma } from '../config/prisma.js';
import { startHoldExpiryWorker } from '../modules/bookings/hold-expiry-worker.service.js';
import { createRedisSeatEventPublisher } from '../modules/realtime/seat-events.publisher.js';

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const POLL_INTERVAL_MS = parsePositiveIntEnv('HOLD_EXPIRY_POLL_INTERVAL_MS', 15_000);
const BATCH_SIZE = parsePositiveIntEnv('HOLD_EXPIRY_BATCH_SIZE', 50);

const seatEventPublisher = createRedisSeatEventPublisher({
  redisUrl: env.REDIS_URL,
});

// Best-effort initial connect; background retries handle late Redis availability
// without ever blocking PostgreSQL hold expiry processing.
void seatEventPublisher.connect();

const worker = startHoldExpiryWorker({
  pollIntervalMs: POLL_INTERVAL_MS,
  batchSize: BATCH_SIZE,
  seatEventPublisher,
  onBatch(summary) {
    if (summary.scanned > 0) {
      console.log('[hold-expiry-worker] batch completed:', summary);
    }
  },
  onBookingError({ bookingId, message }) {
    console.error(`[hold-expiry-worker] booking failed (bookingId=${bookingId}): ${message}`);
  },
  onError(error) {
    console.error(
      '[hold-expiry-worker] batch error:',
      error instanceof Error ? error.message : error,
    );
  },
});

console.log(
  `[hold-expiry-worker] started (pollIntervalMs=${POLL_INTERVAL_MS}, batchSize=${BATCH_SIZE})`,
);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[hold-expiry-worker] received ${signal}, shutting down gracefully...`);
  await worker.stop();
  await seatEventPublisher.close();
  await disconnectPrisma();
  console.log('[hold-expiry-worker] shutdown complete.');
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
