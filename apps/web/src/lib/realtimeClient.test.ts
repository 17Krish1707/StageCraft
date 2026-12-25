import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachShowtimeRealtime,
  isSeatsUpdatedForShowtime,
  type MinimalRealtimeSocket,
  type RealtimeConnectionStatus,
  type RoomAck,
} from './realtimeClient';

type AckCallback = (err: unknown, ack?: RoomAck) => void;

function createMockSocket() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const joinCallbacks: AckCallback[] = [];
  const emittedEvents: Array<{ event: string; payload: unknown }> = [];
  const timeoutValues: number[] = [];

  const socket: MinimalRealtimeSocket = {
    connected: false,
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return socket;
    },
    emit(event, payload) {
      emittedEvents.push({ event, payload });
      return socket;
    },
    timeout(ms) {
      timeoutValues.push(ms);
      return {
        emit(event, payload, ack) {
          emittedEvents.push({ event, payload });
          if (typeof ack === 'function') {
            joinCallbacks.push(ack as AckCallback);
          }
          return socket;
        },
      };
    },
    removeAllListeners() {
      listeners.clear();
      return socket;
    },
    disconnect() {
      socket.connected = false;
      return socket;
    },
    connect() {
      return socket;
    },
  };

  return {
    socket,
    joinCallbacks,
    emittedEvents,
    timeoutValues,
    trigger(event: string, ...args: unknown[]) {
      if (event === 'connect') socket.connected = true;
      if (event === 'disconnect') socket.connected = false;
      for (const fn of listeners.get(event) ?? []) {
        fn(...args);
      }
    },
  };
}

describe('realtimeClient — isSeatsUpdatedForShowtime', () => {
  const showtimeId = '11111111-1111-4111-8111-111111111111';

  it('accepts a valid payload matching the current showtimeId', () => {
    expect(isSeatsUpdatedForShowtime({ showtimeId }, showtimeId)).toBe(true);
  });

  it('ignores events for a different showtimeId', () => {
    expect(
      isSeatsUpdatedForShowtime(
        { showtimeId: '22222222-2222-4222-8222-222222222222' },
        showtimeId,
      ),
    ).toBe(false);
  });

  it('rejects null, primitives, missing fields, and non-string showtimeId', () => {
    expect(isSeatsUpdatedForShowtime(null, showtimeId)).toBe(false);
    expect(isSeatsUpdatedForShowtime(undefined, showtimeId)).toBe(false);
    expect(isSeatsUpdatedForShowtime('string', showtimeId)).toBe(false);
    expect(isSeatsUpdatedForShowtime({}, showtimeId)).toBe(false);
    expect(isSeatsUpdatedForShowtime({ showtimeId: 123 }, showtimeId)).toBe(false);
  });
});

describe('realtimeClient — attachShowtimeRealtime lifecycle', () => {
  const showtimeId = '11111111-1111-4111-8111-111111111111';

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('1: transitions to connected and immediately refetches after successful show:join ack', () => {
    const mock = createMockSocket();
    const statuses: RealtimeConnectionStatus[] = [];
    const onRefresh = vi.fn();

    const cleanup = attachShowtimeRealtime({
      socket: mock.socket,
      showtimeId,
      onStatusChange: (s) => statuses.push(s),
      onRefresh,
      ackTimeoutMs: 2_000,
    });

    mock.trigger('connect');
    expect(mock.emittedEvents).toEqual([{ event: 'show:join', payload: { showtimeId } }]);
    expect(mock.timeoutValues).toEqual([2_000]);
    expect(statuses[statuses.length - 1]).toBe('connecting');
    expect(onRefresh).not.toHaveBeenCalled();

    mock.joinCallbacks[0](null, { ok: true, room: `show:${showtimeId}` });
    expect(statuses[statuses.length - 1]).toBe('connected');
    expect(onRefresh).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it('2: retries transient INTERNAL_ERROR rejections with bounded exponential backoff', () => {
    const mock = createMockSocket();
    const statuses: RealtimeConnectionStatus[] = [];
    const onRefresh = vi.fn();

    const cleanup = attachShowtimeRealtime({
      socket: mock.socket,
      showtimeId,
      onStatusChange: (s) => statuses.push(s),
      onRefresh,
      retryBaseMs: 500,
      retryMaxMs: 5_000,
    });

    mock.trigger('connect');
    expect(mock.joinCallbacks).toHaveLength(1);

    // Attempt 1 fails transiently -> retry scheduled at 500ms
    mock.joinCallbacks[0](null, {
      ok: false,
      error: 'INTERNAL_ERROR',
      message: 'DB hiccup',
    });
    expect(statuses[statuses.length - 1]).toBe('reconnecting');

    vi.advanceTimersByTime(499);
    expect(mock.joinCallbacks).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(mock.joinCallbacks).toHaveLength(2);

    // Attempt 2 fails transiently -> retry scheduled at 1000ms
    mock.joinCallbacks[1](null, {
      ok: false,
      error: 'INTERNAL_ERROR',
      message: 'DB hiccup',
    });
    vi.advanceTimersByTime(999);
    expect(mock.joinCallbacks).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(mock.joinCallbacks).toHaveLength(3);

    // Attempt 3 succeeds -> connected + immediate refetch
    mock.joinCallbacks[2](null, { ok: true, room: `show:${showtimeId}` });
    expect(statuses[statuses.length - 1]).toBe('connected');
    expect(onRefresh).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it('3: handles acknowledgement timeout by switching to reconnecting and retrying', () => {
    const mock = createMockSocket();
    const statuses: RealtimeConnectionStatus[] = [];
    const onRefresh = vi.fn();

    const cleanup = attachShowtimeRealtime({
      socket: mock.socket,
      showtimeId,
      onStatusChange: (s) => statuses.push(s),
      onRefresh,
      retryBaseMs: 500,
    });

    mock.trigger('connect');
    // Simulate Socket.IO ack timeout error
    mock.joinCallbacks[0](new Error('operation has timed out'));
    expect(statuses[statuses.length - 1]).toBe('reconnecting');

    vi.advanceTimersByTime(500);
    expect(mock.joinCallbacks).toHaveLength(2);

    mock.joinCallbacks[1](null, { ok: true, room: `show:${showtimeId}` });
    expect(statuses[statuses.length - 1]).toBe('connected');
    expect(onRefresh).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it('does not retry indefinitely on permanent SHOWTIME_NOT_FOUND and triggers HTTP refresh', () => {
    const mock = createMockSocket();
    const statuses: RealtimeConnectionStatus[] = [];
    const onRefresh = vi.fn();

    const cleanup = attachShowtimeRealtime({
      socket: mock.socket,
      showtimeId,
      onStatusChange: (s) => statuses.push(s),
      onRefresh,
      retryBaseMs: 500,
    });

    mock.trigger('connect');
    mock.joinCallbacks[0](null, {
      ok: false,
      error: 'SHOWTIME_NOT_FOUND',
      message: 'Not found',
    });

    expect(statuses[statuses.length - 1]).toBe('reconnecting');
    expect(onRefresh).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(10_000);
    expect(mock.joinCallbacks).toHaveLength(1);

    cleanup();
  });

  it('4: cancels pending retry on disconnect and rejoins immediately on reconnect', () => {
    const mock = createMockSocket();
    const statuses: RealtimeConnectionStatus[] = [];
    const onRefresh = vi.fn();

    const cleanup = attachShowtimeRealtime({
      socket: mock.socket,
      showtimeId,
      onStatusChange: (s) => statuses.push(s),
      onRefresh,
      retryBaseMs: 500,
    });

    mock.trigger('connect');
    mock.joinCallbacks[0](new Error('timeout'));

    mock.trigger('disconnect');
    expect(statuses[statuses.length - 1]).toBe('reconnecting');

    // Pending retry must NOT fire while disconnected
    vi.advanceTimersByTime(2_000);
    expect(mock.joinCallbacks).toHaveLength(1);

    // Reconnect triggers immediate rejoin + refetch on ack
    mock.trigger('connect');
    expect(mock.joinCallbacks).toHaveLength(2);
    mock.joinCallbacks[1](null, { ok: true, room: `show:${showtimeId}` });
    expect(statuses[statuses.length - 1]).toBe('connected');
    expect(onRefresh).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it('5 & 6: debounces valid seats:updated events and ignores events for other showtimes', () => {
    const mock = createMockSocket();
    const onRefresh = vi.fn();

    const cleanup = attachShowtimeRealtime({
      socket: mock.socket,
      showtimeId,
      onStatusChange: vi.fn(),
      onRefresh,
      debounceMs: 150,
    });

    // Event for another showtime is ignored completely
    mock.trigger('seats:updated', { showtimeId: '22222222-2222-4222-8222-222222222222' });
    vi.advanceTimersByTime(500);
    expect(onRefresh).not.toHaveBeenCalled();

    // Burst of valid events coalesces into a single debounced refetch
    mock.trigger('seats:updated', { showtimeId });
    vi.advanceTimersByTime(100);
    mock.trigger('seats:updated', { showtimeId });
    vi.advanceTimersByTime(149);
    expect(onRefresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it('7: clears pending retry timer and prevents further joins on cleanup/unmount', () => {
    const mock = createMockSocket();
    const onRefresh = vi.fn();

    const cleanup = attachShowtimeRealtime({
      socket: mock.socket,
      showtimeId,
      onStatusChange: vi.fn(),
      onRefresh,
      retryBaseMs: 500,
    });

    mock.trigger('connect');
    mock.joinCallbacks[0](new Error('timeout'));

    cleanup();
    expect(mock.emittedEvents).toContainEqual({ event: 'show:leave', payload: { showtimeId } });

    vi.advanceTimersByTime(10_000);
    expect(mock.joinCallbacks).toHaveLength(1);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('8: ignores late acknowledgements from superseded join attempts', () => {
    const mock = createMockSocket();
    const statuses: RealtimeConnectionStatus[] = [];
    const onRefresh = vi.fn();

    const cleanup = attachShowtimeRealtime({
      socket: mock.socket,
      showtimeId,
      onStatusChange: (s) => statuses.push(s),
      onRefresh,
    });

    mock.trigger('connect');
    const staleAck = mock.joinCallbacks[0];

    // Disconnect and reconnect starts a newer attempt (joinId=2)
    mock.trigger('disconnect');
    mock.trigger('connect');
    const currentAck = mock.joinCallbacks[1];

    // Late success from attempt 1 MUST be ignored
    staleAck(null, { ok: true, room: `show:${showtimeId}` });
    expect(statuses[statuses.length - 1]).toBe('connecting');
    expect(onRefresh).not.toHaveBeenCalled();

    // Only attempt 2's ack transitions to connected and triggers refetch
    currentAck(null, { ok: true, room: `show:${showtimeId}` });
    expect(statuses[statuses.length - 1]).toBe('connected');
    expect(onRefresh).toHaveBeenCalledTimes(1);

    cleanup();
  });
});
