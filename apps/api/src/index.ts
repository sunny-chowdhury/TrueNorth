import { createApp } from './app';
import { config } from './utils/config';
import { logger } from './utils/logger';

const server = createApp().listen(config.port, () => {
  logger.info('api listening', { port: config.port, version: config.version });
});

// ECS sends SIGTERM during canary deploys; drain in-flight requests.
process.on('SIGTERM', () => {
  logger.info('SIGTERM received, closing server');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 25_000).unref();
});
