import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createBookingsRouter } from './modules/bookings/bookings.routes.js';
import { eventsRouter } from './modules/events/events.routes.js';
import { createHealthRouter, type ReadinessStatus } from './modules/health/health.routes.js';
import { organizerRouter } from './modules/organizer/organizer.routes.js';
import { createWebhooksRouter } from './modules/payments/webhooks.routes.js';
import type { SeatEventPublisher } from './modules/realtime/seat-events.publisher.js';
import { createShowsRouter } from './modules/shows/shows.routes.js';
import { errorHandler, notFoundHandler } from './shared/errors.js';
import {
  createRateLimitStore,
  getDefaultRateLimitPolicies,
  type RateLimitPolicies,
  type RateLimitStore,
} from './shared/rate-limiter.js';

export interface CreateAppOptions {
  seatEventPublisher?: SeatEventPublisher;
  rateLimitStore?: RateLimitStore;
  rateLimitPolicies?: Partial<RateLimitPolicies>;
  trustProxyHops?: number;
  getReadiness?: () => ReadinessStatus;
  checkDatabase?: () => Promise<boolean>;
  nodeEnv?: 'development' | 'test' | 'production';
  serveStaticWeb?: boolean;
  staticWebDir?: string;
}

const DEFAULT_WEB_DIST_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../web/dist',
);

export function createApp(options: CreateAppOptions = {}) {
  const app = express();
  const trustProxyHops = options.trustProxyHops ?? env.TRUST_PROXY_HOPS;
  if (!Number.isSafeInteger(trustProxyHops) || trustProxyHops < 0) {
    throw new Error(`Invalid trustProxyHops configuration: ${String(trustProxyHops)}`);
  }
  // Never use a blanket `trust proxy = true`. Setting `false` for 0 hops ignores
  // forwarded headers; setting a positive integer trusts strictly that many hops.
  app.set('trust proxy', trustProxyHops === 0 ? false : trustProxyHops);

  const defaultPolicies = getDefaultRateLimitPolicies();
  const rateLimitStore = options.rateLimitStore ?? createRateLimitStore();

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
  app.use(
    '/api/webhooks',
    createWebhooksRouter({ seatEventPublisher: options.seatEventPublisher }),
  );

  app.use(express.json());

  app.use(
    '/api/health',
    createHealthRouter({
      getReadiness: options.getReadiness,
      checkDatabase: options.checkDatabase,
      nodeEnv: options.nodeEnv,
    }),
  );
  app.use(
    '/api/auth',
    createAuthRouter({
      rateLimitStore,
      rateLimitPolicy: options.rateLimitPolicies?.authIp ?? defaultPolicies.authIp,
    }),
  );
  app.use('/api/events', eventsRouter);
  app.use(
    '/api/shows',
    createShowsRouter({
      seatEventPublisher: options.seatEventPublisher,
      rateLimitStore,
      holdIpPolicy: options.rateLimitPolicies?.holdIp ?? defaultPolicies.holdIp,
      holdUserPolicy: options.rateLimitPolicies?.holdUser ?? defaultPolicies.holdUser,
    }),
  );
  app.use(
    '/api/bookings',
    createBookingsRouter({ seatEventPublisher: options.seatEventPublisher }),
  );
  app.use('/api/organizer', organizerRouter);
  app.use('/api/admin', adminRouter);

  const serveStaticWeb = options.serveStaticWeb ?? env.SERVE_STATIC_WEB;
  if (serveStaticWeb) {
    const webDistDir = options.staticWebDir ?? DEFAULT_WEB_DIST_DIR;
    const indexHtmlPath = path.join(webDistDir, 'index.html');
    if (fs.existsSync(indexHtmlPath)) {
      app.use(express.static(webDistDir, { index: false }));
      app.get('*', (req, res, next) => {
        if (
          req.path === '/api' ||
          req.path.startsWith('/api/') ||
          req.path === '/socket.io' ||
          req.path.startsWith('/socket.io/')
        ) {
          next();
          return;
        }
        res.sendFile(indexHtmlPath);
      });
    } else {
      console.warn(
        `[web] SERVE_STATIC_WEB=true but ${indexHtmlPath} was not found; skipping static SPA serving.`,
      );
    }
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
