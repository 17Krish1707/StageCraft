import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { disconnectPrisma, prisma } from '../config/prisma.js';
import { hashPassword } from '../modules/auth/auth.service.js';
import type { RoomAck } from '../modules/realtime/realtime.schema.js';
import {
  createRealtimeServer,
  type RealtimeServerHandle,
} from '../modules/realtime/realtime.server.js';

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const REAL_REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
const UNREACHABLE_REDIS_URL = 'redis://127.0.0.1:6399';
const REQUIRE_REDIS = process.env.REQUIRE_REDIS === 'true';

let organizerId = '';
let venueId = '';
let publishedEventId = '';
let draftEventId = '';
let publishedFutureShowtimeId = '';
let publishedPastShowtimeId = '';
let draftFutureShowtimeId = '';

interface TestServer {
  httpServer: http.Server;
  realtime: RealtimeServerHandle;
  url: string;
}

const activeServers: TestServer[] = [];
const activeClients: ClientSocket[] = [];

async function startTestServer(options?: {
  redisUrl?: string;
  redisConnectTimeoutMs?: number;
  redisRetryBaseMs?: number;
  redisRetryMaxMs?: number;
}): Promise<TestServer> {
  const app = createApp();
  const httpServer = http.createServer(app);
  const realtime = createRealtimeServer(httpServer, {
    corsOrigin: 'http://localhost:5173',
    redisUrl: options?.redisUrl,
    redisConnectTimeoutMs: options?.redisConnectTimeoutMs ?? 1_000,
    redisRetryBaseMs: options?.redisRetryBaseMs,
    redisRetryMaxMs: options?.redisRetryMaxMs,
  });

  await new Promise<void>((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (httpServer.address() as AddressInfo).port;
  const server: TestServer = {
    httpServer,
    realtime,
    url: `http://127.0.0.1:${port}`,
  };
  activeServers.push(server);
  return server;
}

function connectClient(url: string, extraHeaders?: Record<string, string>): Promise<ClientSocket> {
  const socket = createClient(url, {
    transports: ['websocket'],
    reconnection: false,
    timeout: 3_000,
    ...(extraHeaders ? { extraHeaders } : {}),
  });
  activeClients.push(socket);
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => reject(err));
  });
}

function emitWithAck<T>(socket: ClientSocket, event: string, payload: unknown): Promise<T> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (ack: T) => resolve(ack));
  });
}

async function waitForRoomSize(
  realtime: RealtimeServerHandle,
  room: string,
  expectedSize: number,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const sockets = await realtime.io.in(room).fetchSockets();
    if (sockets.length === expectedSize) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  const actual = (await realtime.io.in(room).fetchSockets()).length;
  throw new Error(`Expected room ${room} size ${expectedSize}, got ${actual}`);
}

async function getFreePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function createTcpProxy(targetHost: string, targetPort: number) {
  const sockets = new Set<net.Socket>();
  const proxyServer = net.createServer((downstream) => {
    const upstream = net.connect(targetPort, targetHost);
    sockets.add(downstream);
    sockets.add(upstream);

    downstream.pipe(upstream);
    upstream.pipe(downstream);

    const cleanup = () => {
      sockets.delete(downstream);
      sockets.delete(upstream);
      downstream.destroy();
      upstream.destroy();
    };
    downstream.on('error', cleanup);
    upstream.on('error', cleanup);
    downstream.on('close', cleanup);
    upstream.on('close', cleanup);
  });

  return {
    listen: (port: number) =>
      new Promise<void>((resolve, reject) => {
        proxyServer.once('error', reject);
        proxyServer.listen(port, '127.0.0.1', () => resolve());
      }),
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        sockets.clear();
        if (!proxyServer.listening) {
          resolve();
          return;
        }
        proxyServer.close(() => resolve());
      }),
  };
}

async function waitForAdapterMode(
  realtime: RealtimeServerHandle,
  expected: 'local' | 'redis',
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (realtime.getAdapterMode() === expected) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(
    `Timed out waiting for realtime adapter mode '${expected}' (got '${realtime.getAdapterMode()}')`,
  );
}

beforeAll(async () => {
  const orgHash = await hashPassword('RealtimeOrg!123');
  const organizer = await prisma.user.create({
    data: {
      name: 'Realtime Organizer',
      email: `m4-rt-org-${runId}@stagecraft.local`,
      passwordHash: orgHash,
      role: 'ORGANIZER',
    },
  });
  organizerId = organizer.id;

  const venue = await prisma.venue.create({
    data: {
      organizerId,
      name: `Realtime Hall ${runId}`,
      city: 'Bengaluru',
      address: '10 Church Street, Bengaluru',
    },
  });
  venueId = venue.id;

  const publishedEvent = await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: `rt-published-${runId}`,
      title: 'Realtime Published Event',
      category: 'Theatre',
      description: 'Published event for Socket.IO room authorization tests.',
      status: 'PUBLISHED',
    },
  });
  publishedEventId = publishedEvent.id;

  const draftEvent = await prisma.event.create({
    data: {
      organizerId,
      venueId,
      slug: `rt-draft-${runId}`,
      title: 'Realtime Draft Event',
      category: 'Theatre',
      description: 'Draft event that must not allow public room joins.',
      status: 'DRAFT',
    },
  });
  draftEventId = draftEvent.id;

  const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const pubFuture = await prisma.showtime.create({
    data: {
      eventId: publishedEventId,
      startsAt: futureDate,
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });
  publishedFutureShowtimeId = pubFuture.id;

  const pubPast = await prisma.showtime.create({
    data: {
      eventId: publishedEventId,
      startsAt: pastDate,
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });
  publishedPastShowtimeId = pubPast.id;

  const draftFuture = await prisma.showtime.create({
    data: {
      eventId: draftEventId,
      startsAt: futureDate,
      holdDurationSeconds: 300,
      status: 'ON_SALE',
    },
  });
  draftFutureShowtimeId = draftFuture.id;
});

afterEach(async () => {
  while (activeClients.length > 0) {
    const client = activeClients.pop()!;
    if (client.connected) {
      client.disconnect();
    }
  }
  while (activeServers.length > 0) {
    const server = activeServers.pop()!;
    await server.realtime.close();
    await new Promise<void>((resolve) => {
      if (!server.httpServer.listening) {
        resolve();
        return;
      }
      server.httpServer.close(() => resolve());
    });
  }
});

afterAll(async () => {
  await prisma.showtime.deleteMany({
    where: { id: { in: [publishedFutureShowtimeId, publishedPastShowtimeId, draftFutureShowtimeId] } },
  });
  await prisma.event.deleteMany({
    where: { id: { in: [publishedEventId, draftEventId] } },
  });
  await prisma.venue.deleteMany({ where: { id: venueId } });
  await prisma.user.deleteMany({ where: { id: organizerId } });
  await disconnectPrisma();
});

describe('M4 Step 4A2A — Socket.IO & Redis Infrastructure', () => {
  it('allows joining a published eligible showtime, leaving it, and cleans up on disconnect', async () => {
    const server = await startTestServer();
    expect(server.realtime.getAdapterMode()).toBe('local');

    const client = await connectClient(server.url);
    const expectedRoom = `show:${publishedFutureShowtimeId}`;

    const joinAck = await emitWithAck<RoomAck>(client, 'show:join', {
      showtimeId: publishedFutureShowtimeId,
    });
    expect(joinAck).toEqual({ ok: true, room: expectedRoom });
    await waitForRoomSize(server.realtime, expectedRoom, 1);

    // Leave explicitly
    const leaveAck = await emitWithAck<RoomAck>(client, 'show:leave', {
      showtimeId: publishedFutureShowtimeId,
    });
    expect(leaveAck).toEqual({ ok: true, room: expectedRoom });
    await waitForRoomSize(server.realtime, expectedRoom, 0);

    // Re-join and verify disconnect removes socket automatically
    const rejoinAck = await emitWithAck<RoomAck>(client, 'show:join', {
      showtimeId: publishedFutureShowtimeId,
    });
    expect(rejoinAck).toEqual({ ok: true, room: expectedRoom });
    await waitForRoomSize(server.realtime, expectedRoom, 1);

    client.disconnect();
    await waitForRoomSize(server.realtime, expectedRoom, 0);
  });

  it('rejects invalid, unknown, draft, and past showtimes on show:join', async () => {
    const server = await startTestServer();
    const client = await connectClient(server.url);

    const invalidUuid = await emitWithAck<RoomAck>(client, 'show:join', {
      showtimeId: 'not-a-uuid',
    });
    expect(invalidUuid.ok).toBe(false);
    if (!invalidUuid.ok) expect(invalidUuid.error).toBe('VALIDATION_ERROR');

    // Strict schema rejects arbitrary room names or extra fields
    const extraField = await emitWithAck<RoomAck>(client, 'show:join', {
      showtimeId: publishedFutureShowtimeId,
      room: 'admin:secret',
    });
    expect(extraField.ok).toBe(false);
    if (!extraField.ok) expect(extraField.error).toBe('VALIDATION_ERROR');

    const unknownShow = await emitWithAck<RoomAck>(client, 'show:join', {
      showtimeId: '00000000-0000-4000-8000-000000000000',
    });
    expect(unknownShow.ok).toBe(false);
    if (!unknownShow.ok) expect(unknownShow.error).toBe('SHOWTIME_NOT_FOUND');

    const draftShow = await emitWithAck<RoomAck>(client, 'show:join', {
      showtimeId: draftFutureShowtimeId,
    });
    expect(draftShow.ok).toBe(false);
    if (!draftShow.ok) expect(draftShow.error).toBe('SHOWTIME_NOT_FOUND');

    const pastShow = await emitWithAck<RoomAck>(client, 'show:join', {
      showtimeId: publishedPastShowtimeId,
    });
    expect(pastShow.ok).toBe(false);
    if (!pastShow.ok) expect(pastShow.error).toBe('SHOWTIME_NOT_FOUND');

    const socketsInDraft = await server.realtime.io
      .in(`show:${draftFutureShowtimeId}`)
      .fetchSockets();
    expect(socketsInDraft).toHaveLength(0);
  });

  it('falls back safely to the local adapter when Redis is unavailable without breaking HTTP API', async () => {
    const server = await startTestServer({
      redisUrl: UNREACHABLE_REDIS_URL,
      redisConnectTimeoutMs: 300,
    });

    const mode = await server.realtime.connectRedis();
    expect(mode).toBe('local');
    expect(server.realtime.getAdapterMode()).toBe('local');

    // HTTP health endpoint remains operational
    const res = await fetch(`${server.url}/api/health`);
    expect(res.status).toBe(200);

    // Local Socket.IO room join and broadcast continue working
    const client = await connectClient(server.url);
    const room = `show:${publishedFutureShowtimeId}`;
    const joinAck = await emitWithAck<RoomAck>(client, 'show:join', {
      showtimeId: publishedFutureShowtimeId,
    });
    expect(joinAck).toEqual({ ok: true, room });

    const received = new Promise<{ message: string }>((resolve) => {
      client.once('test:ping', resolve);
    });
    server.realtime.io.to(room).emit('test:ping', { message: 'local-ok' });
    await expect(received).resolves.toEqual({ message: 'local-ok' });
  });

  it('broadcasts across two separate Socket.IO server instances via the real Redis adapter', async (ctx) => {
    const server1 = await startTestServer({ redisUrl: REAL_REDIS_URL });
    const server2 = await startTestServer({ redisUrl: REAL_REDIS_URL });

    const mode1 = await server1.realtime.connectRedis();
    const mode2 = await server2.realtime.connectRedis();

    if (mode1 !== 'redis' || mode2 !== 'redis') {
      if (REQUIRE_REDIS) {
        throw new Error(
          `Redis is required for this test suite, but adapter modes were server1=${mode1}, server2=${mode2}.`,
        );
      }
      ctx.skip();
      return;
    }

    const clientOnServer1 = await connectClient(server1.url);
    const clientOnServer2 = await connectClient(server2.url);
    const room = `show:${publishedFutureShowtimeId}`;

    const ack1 = await emitWithAck<RoomAck>(clientOnServer1, 'show:join', {
      showtimeId: publishedFutureShowtimeId,
    });
    const ack2 = await emitWithAck<RoomAck>(clientOnServer2, 'show:join', {
      showtimeId: publishedFutureShowtimeId,
    });
    expect(ack1).toEqual({ ok: true, room });
    expect(ack2).toEqual({ ok: true, room });

    // Wait briefly for Redis pub/sub subscription propagation between instances.
    await new Promise((r) => setTimeout(r, 100));

    const payload = { showtimeId: publishedFutureShowtimeId, seq: 1 };
    const received1 = new Promise<typeof payload>((resolve) => {
      clientOnServer1.once('test:fanout', resolve);
    });
    const received2 = new Promise<typeof payload>((resolve) => {
      clientOnServer2.once('test:fanout', resolve);
    });

    // Emit ONLY on server1; clientOnServer2 receives it ONLY via Redis pub/sub adapter.
    server1.realtime.io.to(room).emit('test:fanout', payload);

    await expect(Promise.all([received1, received2])).resolves.toEqual([payload, payload]);
  });

  it('recovers automatically to the Redis adapter when Redis becomes available after startup', async (ctx) => {
    const parsedRedis = new URL(REAL_REDIS_URL);
    const targetHost = parsedRedis.hostname;
    const targetPort = Number(parsedRedis.port || 6379);

    // First verify real Redis is reachable so this test skips cleanly when Redis is off.
    const server2 = await startTestServer({ redisUrl: REAL_REDIS_URL });
    const mode2 = await server2.realtime.connectRedis();
    if (mode2 !== 'redis') {
      if (REQUIRE_REDIS) {
        throw new Error('Redis is required for late-startup recovery test, but Redis is unavailable.');
      }
      ctx.skip();
      return;
    }

    const proxyPort = await getFreePort();
    const proxy = createTcpProxy(targetHost, targetPort);
    let server1: TestServer | null = null;
    let client1: ClientSocket | null = null;
    let client2: ClientSocket | null = null;

    try {
      // 1. Start server1 while proxyPort is closed so initial startup falls back to local.
      server1 = await startTestServer({
        redisUrl: `redis://127.0.0.1:${proxyPort}`,
        redisConnectTimeoutMs: 250,
        redisRetryBaseMs: 100,
        redisRetryMaxMs: 250,
      });

      const initialMode = await server1.realtime.connectRedis();
      expect(initialMode).toBe('local');
      expect(server1.realtime.getAdapterMode()).toBe('local');

      // 2. Connect client1 to server1 and join the showtime room BEFORE Redis recovers.
      const room = `show:${publishedFutureShowtimeId}`;
      client1 = await connectClient(server1.url);
      expect(
        await emitWithAck<RoomAck>(client1, 'show:join', {
          showtimeId: publishedFutureShowtimeId,
        }),
      ).toEqual({ ok: true, room });

      // 3. Connect client2 to server2 (already using Redis) and join the same room.
      client2 = await connectClient(server2.url);
      expect(
        await emitWithAck<RoomAck>(client2, 'show:join', {
          showtimeId: publishedFutureShowtimeId,
        }),
      ).toEqual({ ok: true, room });

      // 4. Bring the proxy online forwarding to real Redis — simulating late Redis availability.
      await proxy.listen(proxyPort);

      // 5. Background retry must attach the Redis adapter automatically without restarting server1.
      await waitForAdapterMode(server1.realtime, 'redis', 5_000);
      expect(server1.realtime.getAdapterMode()).toBe('redis');
      expect(client1.connected).toBe(true);

      await new Promise((r) => setTimeout(r, 100));

      // 6 & 7. Emit from recovered server1: BOTH pre-existing client1 and server2's client2 must receive it.
      const payloadFrom1 = { showtimeId: publishedFutureShowtimeId, source: 'server1' };
      const received1From1 = new Promise<typeof payloadFrom1>((resolve) => {
        client1!.once('test:late-recovery', resolve);
      });
      const received2From1 = new Promise<typeof payloadFrom1>((resolve) => {
        client2!.once('test:late-recovery', resolve);
      });
      server1.realtime.io.to(room).emit('test:late-recovery', payloadFrom1);
      await expect(Promise.all([received1From1, received2From1])).resolves.toEqual([
        payloadFrom1,
        payloadFrom1,
      ]);

      // Also verify reverse fan-out from server2 -> pre-existing client1 on recovered server1.
      const payloadFrom2 = { showtimeId: publishedFutureShowtimeId, source: 'server2' };
      const received1From2 = new Promise<typeof payloadFrom2>((resolve) => {
        client1!.once('test:late-recovery-reverse', resolve);
      });
      server2.realtime.io.to(room).emit('test:late-recovery-reverse', payloadFrom2);
      await expect(received1From2).resolves.toEqual(payloadFrom2);
    } finally {
      // Close clients and server1 cleanly BEFORE tearing down the TCP proxy
      // so node-redis sockets do not emit ECONNRESET during test teardown.
      client1?.disconnect();
      client2?.disconnect();
      if (server1) {
        await server1.realtime.close();
        const idx = activeServers.indexOf(server1);
        if (idx >= 0) activeServers.splice(idx, 1);
      }
      await proxy.close();
    }
  });

  it('rejects WebSocket-only handshakes from disallowed origins and allows configured origins', async () => {
    const server = await startTestServer();

    await expect(
      connectClient(server.url, { origin: 'https://evil.example.com' }),
    ).rejects.toThrow();

    const allowedClient = await connectClient(server.url, {
      origin: 'http://localhost:5173',
    });
    expect(allowedClient.connected).toBe(true);
  });

  it('does not re-add a room that a client leaves during adapter migration to Redis', async (ctx) => {
    const parsedRedis = new URL(REAL_REDIS_URL);
    const targetHost = parsedRedis.hostname;
    const targetPort = Number(parsedRedis.port || 6379);

    const server2 = await startTestServer({ redisUrl: REAL_REDIS_URL });
    const mode2 = await server2.realtime.connectRedis();
    if (mode2 !== 'redis') {
      if (REQUIRE_REDIS) {
        throw new Error('Redis is required for adapter-migration leave test, but Redis is unavailable.');
      }
      ctx.skip();
      return;
    }

    const proxyPort = await getFreePort();
    const proxy = createTcpProxy(targetHost, targetPort);
    let server1: TestServer | null = null;
    let clientLeaving: ClientSocket | null = null;
    let clientStaying: ClientSocket | null = null;
    let client2: ClientSocket | null = null;

    try {
      server1 = await startTestServer({
        redisUrl: `redis://127.0.0.1:${proxyPort}`,
        redisConnectTimeoutMs: 250,
        redisRetryBaseMs: 5_000,
        redisRetryMaxMs: 5_000,
      });

      expect(await server1.realtime.connectRedis()).toBe('local');
      expect(server1.realtime.getAdapterMode()).toBe('local');

      const room = `show:${publishedFutureShowtimeId}`;
      clientLeaving = await connectClient(server1.url);
      clientStaying = await connectClient(server1.url);
      client2 = await connectClient(server2.url);

      expect(
        await emitWithAck<RoomAck>(clientLeaving, 'show:join', {
          showtimeId: publishedFutureShowtimeId,
        }),
      ).toEqual({ ok: true, room });
      expect(
        await emitWithAck<RoomAck>(clientStaying, 'show:join', {
          showtimeId: publishedFutureShowtimeId,
        }),
      ).toEqual({ ok: true, room });
      expect(
        await emitWithAck<RoomAck>(client2, 'show:join', {
          showtimeId: publishedFutureShowtimeId,
        }),
      ).toEqual({ ok: true, room });

      await proxy.listen(proxyPort);

      // Start migration and issue show:leave concurrently before migration completes.
      const migrationPromise = server1.realtime.connectRedis();
      const leaveAckPromise = emitWithAck<RoomAck>(clientLeaving, 'show:leave', {
        showtimeId: publishedFutureShowtimeId,
      });

      const [migratedMode, leaveAck] = await Promise.all([migrationPromise, leaveAckPromise]);
      expect(migratedMode).toBe('redis');
      expect(server1.realtime.getAdapterMode()).toBe('redis');
      expect(leaveAck).toEqual({ ok: true, room });

      await new Promise((r) => setTimeout(r, 100));

      let leavingReceived = false;
      clientLeaving.on('test:migration-leave', () => {
        leavingReceived = true;
      });

      const payload = { showtimeId: publishedFutureShowtimeId, seq: 99 };
      const stayingReceived = new Promise<typeof payload>((resolve) => {
        clientStaying!.once('test:migration-leave', resolve);
      });
      const server2Received = new Promise<typeof payload>((resolve) => {
        client2!.once('test:migration-leave', resolve);
      });

      // Emit from recovered server1: staying client and server2 client MUST receive;
      // leaving client MUST NOT receive (its leave was not overwritten by a stale snapshot).
      server1.realtime.io.to(room).emit('test:migration-leave', payload);

      await expect(Promise.all([stayingReceived, server2Received])).resolves.toEqual([
        payload,
        payload,
      ]);

      // Allow any spurious delivery to settle, then verify leaving client got nothing.
      await new Promise((r) => setTimeout(r, 50));
      expect(leavingReceived).toBe(false);
    } finally {
      clientLeaving?.disconnect();
      clientStaying?.disconnect();
      client2?.disconnect();
      if (server1) {
        await server1.realtime.close();
        const idx = activeServers.indexOf(server1);
        if (idx >= 0) activeServers.splice(idx, 1);
      }
      await proxy.close();
    }
  });
});
