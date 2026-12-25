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

const publisherRef: { current: SeatEventPublisher } = {
  current: NOOP_SEAT_EVENT_PUBLISHER,
};
const app = createApp({
  seatEventPublisher: {
    publishSeatsUpdated: (showtimeId) => publisherRef.current.publishSeatsUpdated(showtimeId),
  },
});
const server = http.createServer(app);
const realtime = createRealtimeServer(server);
publisherRef.current = createSocketIOSeatEventPublisher(realtime.io);

async function start(): Promise<void> {
  await realtime.connectRedis();

  server.listen(env.API_PORT, () => {
    console.log(
      `@stagecraft/api listening on http://localhost:${env.API_PORT} (realtimeAdapter=${realtime.getAdapterMode()})`,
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
