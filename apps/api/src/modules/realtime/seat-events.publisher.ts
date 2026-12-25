import { Emitter } from '@socket.io/redis-emitter';
import { createClient, type RedisClientType } from 'redis';
import type { Server as SocketIOServer } from 'socket.io';
import {
  getShowRoomName,
  SEATS_UPDATED_EVENT,
  type SeatsUpdatedPayload,
} from './realtime.schema.js';

export interface SeatEventPublisher {
  publishSeatsUpdated(showtimeId: string): Promise<void>;
}

export const NOOP_SEAT_EVENT_PUBLISHER: SeatEventPublisher = {
  async publishSeatsUpdated() {
    // Intentionally no-op when realtime publishing is disabled or not wired.
  },
};

function sanitizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  // Strip any embedded credentials if a URL ever appears in an error string.
  return raw.replace(/\/\/[^/\s@]+@/g, '//***@').replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * Best-effort helper to emit a post-commit `seats:updated` invalidation event.
 * Never throws so notification/Redis failures cannot undo committed DB writes.
 */
export async function emitSeatsUpdatedSafely(
  publisher: SeatEventPublisher | undefined,
  showtimeId: string,
): Promise<void> {
  if (!publisher) return;
  try {
    await publisher.publishSeatsUpdated(showtimeId);
  } catch (error) {
    console.warn(
      '[seat-events] failed to publish seats:updated:',
      sanitizeErrorMessage(error),
    );
  }
}

/**
 * API-process publisher backed by the live Socket.IO server (which uses the
 * Redis adapter when connected, or the local adapter as fallback).
 */
export function createSocketIOSeatEventPublisher(io: SocketIOServer): SeatEventPublisher {
  return {
    async publishSeatsUpdated(showtimeId: string): Promise<void> {
      const payload: SeatsUpdatedPayload = { showtimeId };
      io.to(getShowRoomName(showtimeId)).emit(SEATS_UPDATED_EVENT, payload);
    },
  };
}

export interface RedisSeatEventPublisherOptions {
  redisUrl?: string;
  connectTimeoutMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
}

export interface RedisSeatEventPublisherHandle extends SeatEventPublisher {
  connect: () => Promise<boolean>;
  isReady: () => boolean;
  close: () => Promise<void>;
}

/**
 * Standalone worker publisher using `@socket.io/redis-emitter` over a single
 * reusable node-redis client. Safe when Redis is unavailable: skips publishing
 * without blocking or failing PostgreSQL hold-expiry transactions.
 */
export function createRedisSeatEventPublisher(
  options: RedisSeatEventPublisherOptions = {},
): RedisSeatEventPublisherHandle {
  const redisUrl = options.redisUrl;
  const connectTimeoutMs = options.connectTimeoutMs ?? 3_000;
  const retryBaseMs = options.retryBaseMs ?? 1_000;
  const retryMaxMs = options.retryMaxMs ?? 30_000;

  let client: RedisClientType | null = null;
  let emitter: Emitter | null = null;
  let connected = false;
  let closing = false;
  let connectInFlight: Promise<boolean> | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let retryAttempt = 0;

  function clearRetryTimer(): void {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function scheduleRetry(): void {
    if (closing || connected || !redisUrl || retryTimer) return;
    const delayMs = Math.min(retryBaseMs * 2 ** Math.min(retryAttempt, 10), retryMaxMs);
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, delayMs);
    retryTimer.unref?.();
  }

  async function connect(): Promise<boolean> {
    if (!redisUrl) {
      console.warn(
        '[seat-events] REDIS_URL is not configured; worker will not emit seats:updated events.',
      );
      return false;
    }

    if (connected || closing) return connected;
    if (connectInFlight) return connectInFlight;

    clearRetryTimer();

    connectInFlight = (async () => {
      const nextClient: RedisClientType = createClient({
        url: redisUrl,
        socket: {
          connectTimeout: connectTimeoutMs,
          reconnectStrategy(retries) {
            if (!connected) {
              return new Error('Redis unavailable during emitter connection attempt.');
            }
            return Math.min(retries * 250, 5_000);
          },
        },
      });

      nextClient.on('error', (error) => {
        console.warn('[seat-events] Redis emitter error:', sanitizeErrorMessage(error));
      });

      try {
        await nextClient.connect();
        if (closing || !nextClient.isReady) {
          nextClient.destroy();
          return false;
        }

        client = nextClient;
        emitter = new Emitter(nextClient);
        connected = true;
        retryAttempt = 0;
        clearRetryTimer();
        console.log('[seat-events] Redis emitter connected.');
        return true;
      } catch (error) {
        console.warn(
          `[seat-events] Redis emitter unavailable; scheduling retry (attempt=${retryAttempt + 1}):`,
          sanitizeErrorMessage(error),
        );
        nextClient.destroy();
        scheduleRetry();
        return false;
      }
    })().finally(() => {
      connectInFlight = null;
    });

    return connectInFlight;
  }

  async function publishSeatsUpdated(showtimeId: string): Promise<void> {
    if (!emitter || !client?.isReady) {
      return;
    }
    const payload: SeatsUpdatedPayload = { showtimeId };
    emitter.to(getShowRoomName(showtimeId)).emit(SEATS_UPDATED_EVENT, payload);
  }

  async function close(): Promise<void> {
    closing = true;
    clearRetryTimer();
    if (connectInFlight) {
      await connectInFlight;
    }
    if (client) {
      try {
        if (client.isReady) {
          await client.quit();
        } else {
          client.destroy();
        }
      } catch {
        try {
          client.destroy();
        } catch {
          // Ignore cleanup errors during shutdown.
        }
      }
    }
    client = null;
    emitter = null;
    connected = false;
  }

  return {
    connect,
    isReady: () => Boolean(emitter && client?.isReady),
    publishSeatsUpdated,
    close,
  };
}
