import 'dotenv/config';
import { createApp } from './app';
import { cognitoVerifier } from './middleware/auth';
import { createDynamoUserRepo } from './repo/users';
import { createDynamoMessagingRepo } from './repo/messaging';
import { createDynamoZillowFeedRepo } from './repo/zillowFeed';
import { createDynamoHouseholdOnboardingRepo } from './repo/householdOnboarding';
import { createDynamoRealtorPipelineRepo } from './repo/realtorPipeline';
import { createDynamoListingActionsRepo } from './repo/listingActions';
import { createDynamoDealRepository } from './repo/deals';
import { createDynamoHouseholdReadinessRepo } from './repo/householdReadiness';
import { createSesInviteMailer } from './services/inviteMailer';
import { logger } from './utils/logger';

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

const issuer = required('COGNITO_ISSUER');
const clientId = required('COGNITO_CLIENT_ID');
const extensionClientId = process.env.COGNITO_EXTENSION_CLIENT_ID || undefined;
const mainTable = required('TABLE_MAIN');
const isSessionConfigured = process.env.APP_ORIGIN && process.env.COGNITO_DOMAIN && process.env.COGNITO_CLIENT_SECRET;
const app = createApp({
  verify: cognitoVerifier({
    issuer,
    clientIds: extensionClientId ? [clientId, extensionClientId] : [clientId],
    extensionClientId,
  }),
  users: createDynamoUserRepo({ tableName: mainTable }),
  messaging: process.env.TABLE_MESSAGES ? createDynamoMessagingRepo({ mainTable, messagesTable: process.env.TABLE_MESSAGES }) : undefined,
  realtorPipeline: createDynamoRealtorPipelineRepo({ tableName: mainTable }),
  listingActions: createDynamoListingActionsRepo({ tableName: mainTable }),
  deals: createDynamoDealRepository({ tableName: mainTable }),
  readiness: createDynamoHouseholdReadinessRepo({ tableName: mainTable }),
  zillowFeed: createDynamoZillowFeedRepo({ tableName: mainTable }),
  householdOnboarding: {
    repo: createDynamoHouseholdOnboardingRepo({ tableName: mainTable }),
    origin: process.env.ALTERNATE_APP_ORIGIN || process.env.APP_ORIGIN || 'http://localhost:5173',
    sendInvite: process.env.INVITE_FROM_EMAIL ? createSesInviteMailer(process.env.INVITE_FROM_EMAIL) : undefined,
  },
  session: isSessionConfigured ? {
    issuer,
    clientId,
    clientSecret: required('COGNITO_CLIENT_SECRET'),
    domain: required('COGNITO_DOMAIN'),
    origin: required('APP_ORIGIN'),
    alternateOrigin: process.env.ALTERNATE_APP_ORIGIN || undefined,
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
