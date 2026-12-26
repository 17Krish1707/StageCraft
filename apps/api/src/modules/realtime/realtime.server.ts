import type { Server as HttpServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient, type RedisClientType } from 'redis';
import { Server as SocketIOServer } from 'socket.io';
import { env } from '../../config/env.js';
import { isShowtimePubliclyAccessible } from '../shows/shows.service.js';
import {
  getShowRoomName,
  showRoomPayloadSchema,
  type RoomAck,
} from './realtime.schema.js';

export type RealtimeAdapterMode = 'local' | 'redis';

export interface RealtimeServerOptions {
  corsOrigin?: string;
  redisUrl?: string;
  redisConnectTimeoutMs?: number;
  redisRetryBaseMs?: number;
  redisRetryMaxMs?: number;
  checkShowtimeAccessible?: (showtimeId: string) => Promise<boolean>;
}

export interface RealtimeServerHandle {
  io: SocketIOServer;
  getAdapterMode: () => RealtimeAdapterMode;
  isRedisReady: () => boolean;
  connectRedis: () => Promise<RealtimeAdapterMode>;
  close: () => Promise<void>;
}

function parseAllowedOrigins(corsOrigin: string): string[] {
  return corsOrigin
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function isAllowedOrigin(origin: string | undefined, allowedOrigins: string[]): boolean {
  return !origin || allowedOrigins.includes(origin);
}

function sanitizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  // Strip any embedded credentials if a URL ever appears in an error string.
  return raw.replace(/\/\/[^/\s@]+@/g, '//***@').replace(/\s+/g, ' ').trim();
}

function safeAck(ack: unknown, response: RoomAck): void {
  if (typeof ack === 'function') {
    ack(response);
  }
}

async function closeRedisClient(client: RedisClientType | null): Promise<void> {
  if (!client) return;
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

/**
 * Attaches Socket.IO to the existing Node HTTP server with show-specific rooms.
 * Uses the default local adapter until `connectRedis()` succeeds, so a Redis
 * outage never prevents the HTTP API or local realtime service from running.
 */
export function createRealtimeServer(
  httpServer: HttpServer,
  options: RealtimeServerOptions = {},
): RealtimeServerHandle {
  const allowedOrigins = parseAllowedOrigins(options.corsOrigin ?? env.CORS_ORIGIN);
  const redisUrl = options.redisUrl ?? env.REDIS_URL;
  const redisConnectTimeoutMs = options.redisConnectTimeoutMs ?? 3_000;
  const redisRetryBaseMs = options.redisRetryBaseMs ?? 1_000;
  const redisRetryMaxMs = options.redisRetryMaxMs ?? 30_000;
  const checkShowtimeAccessible =
    options.checkShowtimeAccessible ?? isShowtimePubliclyAccessible;

  const io = new SocketIOServer(httpServer, {
    allowRequest(req, callback) {
      if (isAllowedOrigin(req.headers.origin, allowedOrigins)) {
        callback(null, true);
        return;
      }
      callback('Origin not allowed', false);
    },
    cors: {
      origin(origin, callback) {
        if (isAllowedOrigin(origin, allowedOrigins)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    },
  });

  let adapterMode: RealtimeAdapterMode = 'local';
  let pubClient: RedisClientType | null = null;
  let subClient: RedisClientType | null = null;
  let closing = false;
  let connectInFlight: Promise<RealtimeAdapterMode> | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let retryAttempt = 0;

  function clearRetryTimer(): void {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function scheduleRedisRetry(): void {
    if (closing || adapterMode === 'redis' || !redisUrl || retryTimer) {
      return;
    }
    const delayMs = Math.min(
      redisRetryBaseMs * 2 ** Math.min(retryAttempt, 10),
      redisRetryMaxMs,
    );
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connectRedis();
    }, delayMs);
    retryTimer.unref?.();
  }

  io.on('connection', (socket) => {
    socket.on('show:join', async (rawPayload: unknown, ack?: unknown) => {
      const parsed = showRoomPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        safeAck(ack, {
          ok: false,
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid showtimeId.',
        });
        return;
      }

      const { showtimeId } = parsed.data;
      try {
        const accessible = await checkShowtimeAccessible(showtimeId);
        if (!accessible) {
          safeAck(ack, {
            ok: false,
            error: 'SHOWTIME_NOT_FOUND',
            message: 'Showtime not found or not publicly accessible.',
          });
          return;
        }

        const room = getShowRoomName(showtimeId);
        await socket.join(room);
        safeAck(ack, { ok: true, room });
      } catch (error) {
        console.error(
          '[realtime] failed to validate show room join:',
          sanitizeErrorMessage(error),
        );
        safeAck(ack, {
          ok: false,
          error: 'INTERNAL_ERROR',
          message: 'Unable to join show room right now.',
        });
      }
    });

    socket.on('show:leave', async (rawPayload: unknown, ack?: unknown) => {
      const parsed = showRoomPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        safeAck(ack, {
          ok: false,
          error: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Invalid showtimeId.',
        });
        return;
      }

      const room = getShowRoomName(parsed.data.showtimeId);
      await socket.leave(room);
      safeAck(ack, { ok: true, room });
    });
  });

  async function connectRedis(): Promise<RealtimeAdapterMode> {
    if (!redisUrl) {
      console.warn(
        '[realtime] REDIS_URL is not configured; running Socket.IO with local in-memory adapter.',
      );
      return 'local';
    }

    if (adapterMode === 'redis' || closing) {
      return adapterMode;
    }

    if (connectInFlight) {
      return connectInFlight;
    }

    clearRetryTimer();

    connectInFlight = (async () => {
      const nextPub: RedisClientType = createClient({
        url: redisUrl,
        socket: {
          connectTimeout: redisConnectTimeoutMs,
          reconnectStrategy(retries) {
            // Stop initial connection retries quickly if Redis is down so the API
            // falls back immediately and relies on bounded background retries.
            // Once connected (adapterMode === 'redis'), keep automatic reconnects.
            if (adapterMode !== 'redis') {
              return new Error('Redis unavailable during connection attempt.');
            }
            return Math.min(retries * 250, 5_000);
          },
        },
      });

      const nextSub: RedisClientType = nextPub.duplicate();

      nextPub.on('error', (error) => {
        console.error('[realtime] Redis pub error:', sanitizeErrorMessage(error));
      });
      nextSub.on('error', (error) => {
        console.error('[realtime] Redis sub error:', sanitizeErrorMessage(error));
      });

      try {
        await Promise.all([nextPub.connect(), nextSub.connect()]);
        if (closing || !nextPub.isReady || !nextSub.isReady) {
          nextPub.destroy();
          nextSub.destroy();
          return adapterMode;
        }

        // Snapshot, swap, and restore synchronously in a single JS event-loop turn
        // (no `await` inside the loop). `@socket.io/redis-adapter` v8 inherits
        // `Adapter.prototype.addAll()`, which updates `sids`/`rooms` synchronously.
        // Removing `await` prevents concurrent `show:join`, `show:leave`, or
        // `disconnect` handlers from interleaving and being overwritten by a stale snapshot.
        const namespace = io.of('/');
        const savedMemberships: Array<{ socketId: string; rooms: Set<string> }> = [];
        for (const [socketId, socket] of namespace.sockets.entries()) {
          if (socket.rooms.size > 0) {
            savedMemberships.push({ socketId, rooms: new Set(socket.rooms) });
          }
        }

        io.adapter(createAdapter(nextPub, nextSub));

        for (const { socketId, rooms } of savedMemberships) {
          if (namespace.sockets.has(socketId)) {
            void namespace.adapter.addAll(socketId, rooms);
          }
        }

        pubClient = nextPub;
        subClient = nextSub;
        adapterMode = 'redis';
        retryAttempt = 0;
        clearRetryTimer();
        console.log(
          `[realtime] Socket.IO adapter mode changed: local -> redis (restoredSockets=${savedMemberships.length}).`,
        );
        return 'redis';
      } catch (error) {
        console.warn(
          `[realtime] Failed to connect to Redis; keeping local adapter and scheduling retry (attempt=${retryAttempt + 1}):`,
          sanitizeErrorMessage(error),
        );
        nextPub.destroy();
        nextSub.destroy();
        adapterMode = 'local';
        scheduleRedisRetry();
        return 'local';
      }
    })().finally(() => {
      connectInFlight = null;
    });

    return connectInFlight;
  }

  async function close(): Promise<void> {
    closing = true;
    clearRetryTimer();

    if (connectInFlight) {
      await connectInFlight;
    }

    await new Promise<void>((resolve) => {
      io.close(() => {
        resolve();
      });
    });

    await Promise.all([closeRedisClient(pubClient), closeRedisClient(subClient)]);
    pubClient = null;
    subClient = null;
    adapterMode = 'local';
  }

  return {
    io,
    getAdapterMode: () => adapterMode,
    isRedisReady: () =>
      adapterMode === 'redis' && Boolean(pubClient?.isReady && subClient?.isReady),
    connectRedis,
    close,
  };
}
