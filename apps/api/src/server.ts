import { createApp } from './app.js';
import { env } from './config/env.js';
import { disconnectPrisma } from './config/prisma.js';

const app = createApp();

const server = app.listen(env.API_PORT, () => {
  console.log(`@stagecraft/api listening on http://localhost:${env.API_PORT}`);
});

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\nReceived ${signal}. Shutting down gracefully...`);

  server.close(async (closeError) => {
    if (closeError) {
      console.error('Error closing HTTP server:', closeError);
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
  });
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
