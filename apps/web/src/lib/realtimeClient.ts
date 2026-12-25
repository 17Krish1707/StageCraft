import { io, type Socket } from 'socket.io-client';

export type RealtimeConnectionStatus = 'connecting' | 'connected' | 'reconnecting';

export interface RoomAckSuccess {
  ok: true;
  room: string;
}

export interface RoomAckError {
  ok: false;
  error: string;
  message: string;
}

export type RoomAck = RoomAckSuccess | RoomAckError;

export interface SeatsUpdatedPayload {
  showtimeId: string;
}

export function getRealtimeServerOrigin(): string | undefined {
  const configured = import.meta.env.VITE_API_BASE_URL as string | undefined;
  if (!configured) return undefined;
  const trimmed = configured.trim().replace(/\/+$/, '');
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Validates that a `seats:updated` event carries a string `showtimeId`
 * matching the currently displayed showtime.
 */
export function isSeatsUpdatedForShowtime(
  payload: unknown,
  expectedShowtimeId: string,
): payload is SeatsUpdatedPayload {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const candidate = payload as { showtimeId?: unknown };
  return (
    typeof candidate.showtimeId === 'string' &&
    candidate.showtimeId === expectedShowtimeId
  );
}

/**
 * Creates a Socket.IO client configured for public showtime room subscriptions.
 * Uses `autoConnect: false` so listeners are registered before connecting, and
 * intentionally never attaches JWT access tokens.
 */
export function createShowtimeSocket(): Socket {
  const origin = getRealtimeServerOrigin();
  return io(origin, {
    autoConnect: false,
    withCredentials: true,
    reconnection: true,
  });
}

export interface MinimalRealtimeSocket {
  connected: boolean;
  on: (event: string, listener: (...args: unknown[]) => void) => unknown;
  emit: (event: string, ...args: unknown[]) => unknown;
  timeout: (ms: number) => { emit: (event: string, ...args: unknown[]) => unknown };
  removeAllListeners: () => unknown;
  disconnect: () => unknown;
  connect: () => unknown;
}

export interface AttachShowtimeRealtimeOptions {
  socket: MinimalRealtimeSocket;
  showtimeId: string;
  onStatusChange: (status: RealtimeConnectionStatus) => void;
  onRefresh: () => void;
  isCurrent?: () => boolean;
  ackTimeoutMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  debounceMs?: number;
}

const DEFAULT_ACK_TIMEOUT_MS = 3_000;
const DEFAULT_RETRY_BASE_MS = 500;
const DEFAULT_RETRY_MAX_MS = 5_000;
const DEFAULT_DEBOUNCE_MS = 150;

/**
 * Attaches listeners, manages `show:join` acknowledgements with timeout and
 * bounded exponential backoff retry, debounces `seats:updated` invalidations,
 * and returns a cleanup function for unmount / showtime navigation.
 */
export function attachShowtimeRealtime(
  options: AttachShowtimeRealtimeOptions,
): () => void {
  const {
    socket,
    showtimeId,
    onStatusChange,
    onRefresh,
    isCurrent,
    ackTimeoutMs = DEFAULT_ACK_TIMEOUT_MS,
    retryBaseMs = DEFAULT_RETRY_BASE_MS,
    retryMaxMs = DEFAULT_RETRY_MAX_MS,
    debounceMs = DEFAULT_DEBOUNCE_MS,
  } = options;

  let disposed = false;
  let activeJoinId = 0;
  let retryAttempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const isActive = () => !disposed && (isCurrent ? isCurrent() : true);

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const clearDebounceTimer = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const scheduleRefetch = (immediate: boolean) => {
    clearDebounceTimer();
    if (immediate) {
      onRefresh();
      return;
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (!isActive()) return;
      onRefresh();
    }, debounceMs);
  };

  const scheduleJoinRetry = () => {
    if (!isActive() || !socket.connected || retryTimer !== null) {
      return;
    }
    const delayMs = Math.min(retryBaseMs * 2 ** Math.min(retryAttempt, 10), retryMaxMs);
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      attemptJoin();
    }, delayMs);
  };

  const attemptJoin = () => {
    if (!isActive() || !socket.connected) {
      return;
    }
    clearRetryTimer();
    activeJoinId += 1;
    const joinId = activeJoinId;

    onStatusChange('connecting');

    socket.timeout(ackTimeoutMs).emit(
      'show:join',
      { showtimeId },
      (err: unknown, ack?: unknown) => {
        if (!isActive() || joinId !== activeJoinId) {
          return;
        }

        if (err) {
          onStatusChange('reconnecting');
          scheduleJoinRetry();
          return;
        }

        const roomAck = ack as RoomAck | undefined;
        if (roomAck?.ok) {
          retryAttempt = 0;
          clearRetryTimer();
          onStatusChange('connected');
          // Immediate refetch closes the gap between initial HTTP load and room join.
          scheduleRefetch(true);
          return;
        }

        if (roomAck && roomAck.error === 'INTERNAL_ERROR') {
          onStatusChange('reconnecting');
          scheduleJoinRetry();
          return;
        }

        // Permanent errors (e.g. SHOWTIME_NOT_FOUND, VALIDATION_ERROR): do not retry indefinitely.
        // Trigger an HTTP refresh so existing 404 handling takes over.
        clearRetryTimer();
        onStatusChange('reconnecting');
        scheduleRefetch(true);
      },
    );
  };

  onStatusChange('connecting');

  socket.on('connect', () => {
    if (!isActive()) return;
    retryAttempt = 0;
    attemptJoin();
  });

  socket.on('seats:updated', (payload: unknown) => {
    if (!isActive()) return;
    if (!isSeatsUpdatedForShowtime(payload, showtimeId)) return;
    scheduleRefetch(false);
  });

  socket.on('disconnect', () => {
    if (!isActive()) return;
    activeJoinId += 1;
    clearRetryTimer();
    onStatusChange('reconnecting');
  });

  socket.on('connect_error', () => {
    if (!isActive()) return;
    onStatusChange('reconnecting');
  });

  socket.connect();

  return () => {
    disposed = true;
    activeJoinId += 1;
    clearRetryTimer();
    clearDebounceTimer();
    if (socket.connected) {
      socket.emit('show:leave', { showtimeId });
    }
    socket.removeAllListeners();
    socket.disconnect();
  };
}
