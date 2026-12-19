import express from 'express';
import helmet from 'helmet';
import { healthRouter } from './modules/health/health.routes.js';
import { errorHandler, notFoundHandler } from './shared/errors.js';

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(express.json());

  app.use('/api/health', healthRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
