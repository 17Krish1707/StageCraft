import { disconnectPrisma } from '../config/prisma.js';
import { startRefundRecoveryWorker } from '../modules/payments/refund-worker.service.js';

const POLL_INTERVAL_MS = 30_000;
const BATCH_SIZE = 10;

const worker = startRefundRecoveryWorker({
  pollIntervalMs: POLL_INTERVAL_MS,
  batchSize: BATCH_SIZE,
  onBatch(summary) {
    if (summary.scanned > 0) {
      console.log('[refund-worker] batch completed:', summary);
    }
  },
  onError(error) {
    console.error('[refund-worker] batch error:', error instanceof Error ? error.message : error);
  },
});

console.log(
  `[refund-worker] started (pollIntervalMs=${POLL_INTERVAL_MS}, batchSize=${BATCH_SIZE})`,
);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[refund-worker] received ${signal}, shutting down gracefully...`);
  await worker.stop();
  await disconnectPrisma();
  console.log('[refund-worker] shutdown complete.');
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
