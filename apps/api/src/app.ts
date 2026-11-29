import compression from 'compression';
import express from 'express';
import helmet from 'helmet';
import { errorHandler } from './middleware/errorHandler';
import { notFoundHandler } from './middleware/notFoundHandler';
import routes, { health } from './routes';

export function createApp() {
  const app = express();

  // Behind CloudFront + the Express-Mode ALB. No CORS: single origin (spec §11.5).
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));
  app.use(compression());

  // ALB health check (Express Mode health_check_path).
  app.get('/health', (_req, res) => res.json(health()));
  app.use('/api/v1', routes);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
