import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { bookingsRouter } from './modules/bookings/bookings.routes.js';
import { eventsRouter } from './modules/events/events.routes.js';
import { healthRouter } from './modules/health/health.routes.js';
import { organizerRouter } from './modules/organizer/organizer.routes.js';
import { webhooksRouter } from './modules/payments/webhooks.routes.js';
import { showsRouter } from './modules/shows/shows.routes.js';
import { errorHandler, notFoundHandler } from './shared/errors.js';

export function createApp() {
  const app = express();

  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        // Allow non-browser requests (e.g. curl, Supertest) with no Origin header,
        // and strictly allow only configured frontend origins for browser requests.
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );
  app.use(cookieParser());

  // Webhook routes MUST mount before global express.json() so HMAC verification
  // receives the exact raw request-body bytes.
  app.use('/api/webhooks', webhooksRouter);

  app.use(express.json());

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/events', eventsRouter);
  app.use('/api/shows', showsRouter);
  app.use('/api/bookings', bookingsRouter);
  app.use('/api/organizer', organizerRouter);
  app.use('/api/admin', adminRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
