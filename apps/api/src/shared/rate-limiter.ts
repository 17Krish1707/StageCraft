import crypto from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { createClient, type RedisClientType } from 'redis';
import { env } from '../config/env.js';
import { AppError } from './errors.js';

export type RateLimitStoreMode = 'redis' | 'memory';

export interface RateLimitConsumeParams {
  key: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterMs: number;
  /** Milliseconds until the oldest active entry in the sliding window expires. */
  resetAfterMs: number;
}

export interface RateLimitStore {
  consume(params: RateLimitConsumeParams): Promise<RateLimitResult>;
  getMode(): RateLimitStoreMode;
  isReady(): boolean;
  connect(): Promise<RateLimitStoreMode>;
  close(): Promise<void>;
}

export interface RateLimitPolicy {
  limit: number;
  windowMs: number;
}

export interface RateLimitPolicies {
  authIp: RateLimitPolicy;
  holdIp: RateLimitPolicy;
  holdUser: RateLimitPolicy;
}

export function getDefaultRateLimitPolicies(): RateLimitPolicies {
  return {
    authIp: {
      limit: env.RATE_LIMIT_AUTH_MAX,
      windowMs: env.RATE_LIMIT_AUTH_WINDOW_MS,
    },
    holdIp: {
      limit: env.RATE_LIMIT_HOLD_IP_MAX,
      windowMs: env.RATE_LIMIT_HOLD_IP_WINDOW_MS,
    },
    holdUser: {
      limit: env.RATE_LIMIT_HOLD_USER_MAX,
      windowMs: env.RATE_LIMIT_HOLD_USER_WINDOW_MS,
    },
  };
}

/**
 * Atomic Redis sliding-window rate limiter implemented with a sorted set (ZSET).
 *
 * Uses Redis server `TIME` by default so distributed API instances do not depend
 * on synchronized host clocks. An optional `ARGV[4]` timestamp override is
 * supported strictly for deterministic tests.
 *
 * KEYS[1]: rate-limit key
 * ARGV[1]: windowMs (sliding window duration in milliseconds)
 * ARGV[2]: limit (max allowed requests within window)
 * ARGV[3]: unique member suffix (prevents collisions within the same millisecond)
 * ARGV[4]: optional overrideNowMs (empty string in production to use Redis TIME)
 *
 * Returns: { allowed (0|1), remaining, retryAfterMs, resetAfterMs }
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local windowMs = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local memberSuffix = ARGV[3]
local overrideNow = ARGV[4]

local nowMs
if overrideNow ~= nil and overrideNow ~= '' then
  nowMs = tonumber(overrideNow)
else
  local timeParts = redis.call('TIME')
  nowMs = (tonumber(timeParts[1]) * 1000) + math.floor(tonumber(timeParts[2]) / 1000)
end

local windowStart = nowMs - windowMs
redis.call('ZREMRANGEBYSCORE', key, '-inf', windowStart)

local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestScore = nowMs
  if oldest and #oldest >= 2 then
    oldestScore = tonumber(oldest[2])
  end
  local resetAfterMs = (oldestScore + windowMs) - nowMs
  if resetAfterMs < 1 then
    resetAfterMs = 1
  end
  redis.call('PEXPIRE', key, windowMs)
  return { 0, 0, resetAfterMs, resetAfterMs }
end

local member = tostring(nowMs) .. ':' .. memberSuffix
redis.call('ZADD', key, nowMs, member)
redis.call('PEXPIRE', key, windowMs)

local remaining = limit - (count + 1)
if remaining < 0 then
  remaining = 0
end

local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local oldestScore = nowMs
if oldest and #oldest >= 2 then
  oldestScore = tonumber(oldest[2])
end
local resetAfterMs = (oldestScore + windowMs) - nowMs
if resetAfterMs < 0 then
  resetAfterMs = 0
end

return { 1, remaining, 0, resetAfterMs }
`;

function sanitizeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/\/\/[^/\s@]+@/g, '//***@').replace(/\s+/g, ' ').trim().slice(0, 200);
}

interface MemoryBucket {
  timestamps: number[];
  windowMs: number;
}

/**
 * Per-process in-memory sliding-window fallback store.
 *
 * NOTE: When Redis is unavailable, fallback limits are enforced strictly per
 * Node.js process and are NOT globally consistent across multiple API instances.
 *
 * Safety guarantees:
 * - Each bucket stores its own `windowMs` and expires using that duration.
 * - Active (non-expired) buckets are never evicted to make room for new keys.
 * - If capacity is full and no expired bucket can be purged, new keys fail closed.
 */
export class InMemorySlidingWindowStore {
  private readonly buckets = new Map<string, MemoryBucket>();
  private readonly maxKeys: number;
  private readonly nowFn: () => number;

  constructor(options: { maxKeys?: number; nowFn?: () => number } = {}) {
    this.maxKeys = options.maxKeys ?? 10_000;
    this.nowFn = options.nowFn ?? Date.now;
  }

  consume(params: RateLimitConsumeParams): RateLimitResult {
    const nowMs = this.nowFn();
    const existing = this.buckets.get(params.key);
    const bucketWindowMs = params.windowMs;
    const windowStart = nowMs - bucketWindowMs;

    const active = existing ? existing.timestamps.filter((ts) => ts > windowStart) : [];

    if (active.length >= params.limit) {
      this.buckets.set(params.key, { timestamps: active, windowMs: bucketWindowMs });
      const oldestTs = active[0] ?? nowMs;
      const resetAfterMs = Math.max(1, oldestTs + bucketWindowMs - nowMs);
      return {
        allowed: false,
        limit: params.limit,
        remaining: 0,
        retryAfterMs: resetAfterMs,
        resetAfterMs,
      };
    }

    if (!existing && this.buckets.size >= this.maxKeys) {
      this.evictExpired(nowMs);
      if (this.buckets.size >= this.maxKeys) {
        // Capacity is completely occupied by active buckets: fail closed for new keys
        // and tell the caller to retry when the earliest existing bucket expires.
        const retryAfterMs = this.computeEarliestExpiryDelayMs(nowMs, bucketWindowMs);
        return {
          allowed: false,
          limit: params.limit,
          remaining: 0,
          retryAfterMs,
          resetAfterMs: retryAfterMs,
        };
      }
    }

    active.push(nowMs);
    this.buckets.set(params.key, { timestamps: active, windowMs: bucketWindowMs });

    const oldestTs = active[0] ?? nowMs;
    const resetAfterMs = Math.max(0, oldestTs + bucketWindowMs - nowMs);
    return {
      allowed: true,
      limit: params.limit,
      remaining: Math.max(0, params.limit - active.length),
      retryAfterMs: 0,
      resetAfterMs,
    };
  }

  private evictExpired(nowMs: number): void {
    for (const [key, bucket] of this.buckets.entries()) {
      const latest = bucket.timestamps[bucket.timestamps.length - 1] ?? 0;
      if (latest <= nowMs - bucket.windowMs) {
        this.buckets.delete(key);
      }
    }
  }

  private computeEarliestExpiryDelayMs(nowMs: number, fallbackWindowMs: number): number {
    let earliestExpiryMs = Infinity;
    for (const bucket of this.buckets.values()) {
      const latest = bucket.timestamps[bucket.timestamps.length - 1] ?? nowMs;
      const expiryMs = latest + bucket.windowMs;
      if (expiryMs < earliestExpiryMs) {
        earliestExpiryMs = expiryMs;
      }
    }
    if (!Number.isFinite(earliestExpiryMs)) {
      return Math.max(1, fallbackWindowMs);
    }
    return Math.max(1, earliestExpiryMs - nowMs);
  }
}

export interface CreateRateLimitStoreOptions {
  redisUrl?: string;
  keyPrefix?: string;
  maxMemoryKeys?: number;
  connectTimeoutMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** Optional clock override strictly for deterministic tests. */
  nowFn?: () => number;
  /** When true (default in production), fail closed with 503 instead of using memory fallback. */
  requireRedis?: boolean;
  onModeChange?: (mode: RateLimitStoreMode, reason?: string) => void;
}

function safeDestroyClient(client: RedisClientType | null): void {
  if (!client) return;
  try {
    client.destroy();
  } catch {
    // Ignore cleanup errors during teardown.
  }
}

/**
 * Creates a reusable rate-limit store backed by Redis sorted sets + Lua script,
 * with bounded in-memory fallback and automatic background recovery to Redis.
 *
 * Uses a single reusable Redis connection (never one connection per request).
 */
export function createRateLimitStore(
  options: CreateRateLimitStoreOptions = {},
): RateLimitStore {
  const redisUrl = options.redisUrl;
  const keyPrefix = options.keyPrefix ?? 'rl:';
  const connectTimeoutMs = options.connectTimeoutMs ?? 3_000;
  const retryBaseMs = options.retryBaseMs ?? 1_000;
  const retryMaxMs = options.retryMaxMs ?? 30_000;
  const requireRedis = options.requireRedis ?? env.NODE_ENV === 'production';
  const hasNowOverride = typeof options.nowFn === 'function';
  const nowFn = options.nowFn ?? Date.now;

  const memoryStore = new InMemorySlidingWindowStore({
    maxKeys: options.maxMemoryKeys,
    nowFn,
  });

  let client: RedisClientType | null = null;
  let mode: RateLimitStoreMode = 'memory';
  let fallbackWarned = false;
  let closing = false;
  let connectInFlight: Promise<RateLimitStoreMode> | null = null;
  let retryTimer: NodeJS.Timeout | null = null;
  let retryAttempt = 0;

  function logFallbackOnce(reason: string): void {
    if (!fallbackWarned) {
      fallbackWarned = true;
      if (requireRedis) {
        console.error(
          `[rate-limit] Redis unavailable in fail-closed mode (${reason}). Rate-limited requests will return 503 until Redis reconnects.`,
        );
      } else {
        console.warn(
          `[rate-limit] Redis unavailable; using per-process in-memory fallback (${reason}). Limits are not globally shared across API instances while in fallback mode.`,
        );
      }
      options.onModeChange?.('memory', reason);
    }
  }

  function clearRetryTimer(): void {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function scheduleRetry(): void {
    if (closing || mode === 'redis' || !redisUrl || retryTimer) {
      return;
    }
    const delayMs = Math.min(retryBaseMs * 2 ** Math.min(retryAttempt, 10), retryMaxMs);
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, delayMs);
    retryTimer.unref?.();
  }

  function handleRuntimeDisconnect(staleClient: RedisClientType, reason: string): void {
    if (client !== staleClient || closing) {
      return;
    }
    mode = 'memory';
    logFallbackOnce(reason);
    scheduleRetry();
  }

  async function connect(): Promise<RateLimitStoreMode> {
    if (!redisUrl) {
      logFallbackOnce('REDIS_URL is not configured');
      return 'memory';
    }
    if (closing || mode === 'redis') {
      return mode;
    }
    if (connectInFlight) {
      return connectInFlight;
    }

    clearRetryTimer();

    connectInFlight = (async () => {
      const nextClient: RedisClientType = createClient({
        url: redisUrl,
        socket: {
          connectTimeout: connectTimeoutMs,
          reconnectStrategy() {
            // Let our single-flight bounded exponential retry loop own reconnection
            // so stale clients are always cleaned up cleanly before replacement.
            return new Error('Managed by rate-limiter retry loop.');
          },
        },
      });

      nextClient.on('error', (error) => {
        if (client === nextClient) {
          handleRuntimeDisconnect(nextClient, sanitizeErrorMessage(error));
        }
      });

      nextClient.on('end', () => {
        if (client === nextClient) {
          handleRuntimeDisconnect(nextClient, 'Redis connection ended');
        }
      });

      try {
        await nextClient.connect();
        if (closing || !nextClient.isReady) {
          safeDestroyClient(nextClient);
          return mode;
        }

        // Clean up any stale prior client before replacing it.
        if (client && client !== nextClient) {
          safeDestroyClient(client);
        }

        client = nextClient;
        mode = 'redis';
        fallbackWarned = false;
        retryAttempt = 0;
        clearRetryTimer();
        console.log('[rate-limit] Connected to Redis sliding-window rate-limit store.');
        options.onModeChange?.('redis');
        return 'redis';
      } catch (error) {
        safeDestroyClient(nextClient);
        mode = 'memory';
        logFallbackOnce(sanitizeErrorMessage(error));
        scheduleRetry();
        return 'memory';
      }
    })().finally(() => {
      connectInFlight = null;
    });

    return connectInFlight;
  }

  async function consume(params: RateLimitConsumeParams): Promise<RateLimitResult> {
    if (mode === 'redis' && client && client.isReady) {
      const memberSuffix = crypto.randomUUID();
      const overrideNow = hasNowOverride ? String(nowFn()) : '';
      const fullKey = `${keyPrefix}${params.key}`;
      try {
        const raw = (await client.eval(SLIDING_WINDOW_LUA, {
          keys: [fullKey],
          arguments: [
            String(params.windowMs),
            String(params.limit),
            memberSuffix,
            overrideNow,
          ],
        })) as [number, number, number, number];

        return {
          allowed: Number(raw[0]) === 1,
          limit: params.limit,
          remaining: Number(raw[1]),
          retryAfterMs: Number(raw[2]),
          resetAfterMs: Number(raw[3]),
        };
      } catch (error) {
        handleRuntimeDisconnect(client, sanitizeErrorMessage(error));
      }
    }

    if (requireRedis) {
      throw new AppError(
        503,
        'RATE_LIMITER_UNAVAILABLE',
        'Rate limiting service is temporarily unavailable. Please try again shortly.',
      );
    }

    return memoryStore.consume(params);
  }

  async function close(): Promise<void> {
    closing = true;
    clearRetryTimer();
    if (connectInFlight) {
      await connectInFlight;
    }
    const current = client;
    client = null;
    mode = 'memory';
    if (current) {
      try {
        if (current.isReady) {
          await current.quit();
        } else {
          safeDestroyClient(current);
        }
      } catch {
        safeDestroyClient(current);
      }
    }
  }

  return {
    consume,
    getMode: () => mode,
    isReady: () => mode === 'redis' && Boolean(client?.isReady),
    connect,
    close,
  };
}

export interface CreateRateLimitMiddlewareOptions {
  store: RateLimitStore;
  prefix: string;
  policy: RateLimitPolicy;
  keyGenerator: (req: Request) => string;
  message?: string;
}

/**
 * Express middleware enforcing a sliding-window rate limit using the existing
 * AppError/error-handler convention. Fails closed with 503 if the limiter
 * unexpectedly throws, and never exposes Redis internals to clients.
 */
export function createRateLimitMiddleware(
  options: CreateRateLimitMiddlewareOptions,
): RequestHandler {
  const message = options.message ?? 'Too many requests. Please try again later.';

  return async (req, res, next) => {
    try {
      const identifier = options.keyGenerator(req);
      const result = await options.store.consume({
        key: `${options.prefix}:${identifier}`,
        limit: options.policy.limit,
        windowMs: options.policy.windowMs,
      });

      res.setHeader('RateLimit-Limit', String(result.limit));
      res.setHeader('RateLimit-Remaining', String(result.remaining));
      res.setHeader(
        'RateLimit-Reset',
        String(Math.max(0, Math.ceil(result.resetAfterMs / 1000))),
      );

      if (!result.allowed) {
        const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
        res.setHeader('Retry-After', String(retryAfterSeconds));
        next(new AppError(429, 'RATE_LIMIT_EXCEEDED', message));
        return;
      }

      next();
    } catch {
      next(
        new AppError(
          503,
          'RATE_LIMITER_UNAVAILABLE',
          'Request could not be processed right now. Please try again shortly.',
        ),
      );
    }
  };
}
