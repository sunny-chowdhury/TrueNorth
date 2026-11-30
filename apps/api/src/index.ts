import 'dotenv/config';
import { createApp } from './app';
import { cognitoVerifier } from './middleware/auth';
import { createDynamoUserRepo } from './repo/users';
import { logger } from './utils/logger';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

const issuer = required('COGNITO_ISSUER');
const clientId = required('COGNITO_CLIENT_ID');
const isSessionConfigured = process.env.APP_ORIGIN && process.env.COGNITO_DOMAIN && process.env.COGNITO_CLIENT_SECRET;
const app = createApp({
  verify: cognitoVerifier({
    issuer,
    clientIds: [clientId, process.env.COGNITO_EXTENSION_CLIENT_ID].filter(Boolean) as string[],
  }),
  users: createDynamoUserRepo({ tableName: required('TABLE_MAIN') }),
  session: isSessionConfigured ? {
    issuer,
    clientId,
    clientSecret: required('COGNITO_CLIENT_SECRET'),
    domain: required('COGNITO_DOMAIN'),
    origin: required('APP_ORIGIN'),
  } : undefined,
  version: process.env.APP_VERSION,
  minExtensionVersion: process.env.MIN_EXTENSION_VERSION,
});

const port = Number(process.env.PORT ?? 4000);
const server = app.listen(port, () => logger.info(`api listening on ${port}`));

// ECS sends SIGTERM before stopping a task; let in-flight requests finish.
process.on('SIGTERM', () => {
  logger.info('SIGTERM received, draining');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 25_000).unref();
});
