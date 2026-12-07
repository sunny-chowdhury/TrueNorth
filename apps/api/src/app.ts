import compression from 'compression';
import cookieParser from 'cookie-parser';
import express, { Router } from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { DEFAULT_TEMPLATE } from '@turnnorth/shared';
import { authSessionRouter, AuthSessionDependencies } from './authSession';
import { authenticate, AuthedRequest, TokenVerifier, webClientOnly } from './middleware/auth';
import { errorHandler } from './middleware/errorHandler';
import { notFoundHandler } from './middleware/notFoundHandler';
import { UserRepo } from './repo/users';
import type { RealtorPipelineRepo } from './repo/realtorPipeline';
import type { DealRepo } from './repo/deals';
import { createDealRouter } from './routes/deals';
import { createRealtorTodayRouter } from './routes/realtorToday';
import { createRealtorPipelineRouter } from './routes/realtorPipeline';
import type { ListingActionsRepo } from './repo/listingActions';
import { createListingActionsRouter } from './routes/listingActions';
import type { HouseholdReadinessRepo } from './repo/householdReadiness';
import { createHouseholdReadinessRouter } from './routes/householdReadiness';
import { type MessagingRepo } from './repo/messaging';
import { messagingRouter } from './routes/messaging';
import { ZillowFeedRepo } from './repo/zillowFeed';
import { createZillowFeedRouter } from './routes/zillowFeed';
import { HouseholdOnboardingDependencies, householdOnboardingRoutes, publicInvitationRoutes } from './routes/householdOnboarding';
import { logger } from './utils/logger';
import { safeRequestPath } from './utils/requestPath';

export interface AppDeps {
  verify: TokenVerifier;
  users: UserRepo;
  version?: string;
  minExtensionVersion?: string;
  session?: Omit<AuthSessionDependencies, 'verify' | 'users'>;
  messaging?: MessagingRepo;
  zillowFeed?: ZillowFeedRepo;
  householdOnboarding?: HouseholdOnboardingDependencies;
  readiness?: HouseholdReadinessRepo;
  listingActions?: ListingActionsRepo;
  realtorPipeline?: RealtorPipelineRepo;
  deals?: DealRepo;
}

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  // CloudFront → ALB → task: trust the proxy chain for client IPs and secure cookies.
  app.set('trust proxy', true);
  app.use(helmet());
  // Same-origin behind CloudFront (tech spec §11.5): no CORS middleware for the web app.
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(compression());
  if (process.env.NODE_ENV !== 'test') {
    morgan.token('safe-path', (req: express.Request) => safeRequestPath(req.originalUrl));
    app.use(morgan(':remote-addr [:date[clf]] ":method :safe-path HTTP/:http-version" :status :res[content-length] ":user-agent"', {
      stream: { write: (message) => logger.info(message.trim()) },
    }));
  }

  // Express Mode's ALB health check target.
  app.get('/health', (_req, res) => {
    res.json({
      status: 'healthy',
      version: deps.version ?? 'dev',
      minExtensionVersion: deps.minExtensionVersion ?? '0.0.0',
      uptime: process.uptime(),
    });
  });

  const v1 = Router();
  if (deps.session) v1.use('/auth', authSessionRouter({ ...deps.session, verify: deps.verify, users: deps.users }));
  if (deps.householdOnboarding) v1.use(publicInvitationRoutes(deps.householdOnboarding.repo));
  v1.use(authenticate({ verify: deps.verify, users: deps.users }));
  if (deps.householdOnboarding) v1.use(householdOnboardingRoutes(deps.householdOnboarding));
  if (deps.messaging) v1.use('/threads', messagingRouter(deps.messaging));
  if (deps.realtorPipeline && deps.listingActions) {
    v1.use(createRealtorTodayRouter({ pipeline: deps.realtorPipeline, listingActions: deps.listingActions, messaging: deps.messaging, deals: deps.deals }));
  }
  if (deps.realtorPipeline) v1.use(createRealtorPipelineRouter(deps.realtorPipeline));
  if (deps.deals) v1.use(createDealRouter(deps.deals));
  if (deps.listingActions) v1.use(createListingActionsRouter(deps.listingActions));
  if (deps.readiness) v1.use(createHouseholdReadinessRouter(deps.readiness));
  if (deps.zillowFeed) v1.use(createZillowFeedRouter(deps.zillowFeed));

  v1.get('/users/me', webClientOnly, (req: AuthedRequest, res) => {
    const { user, activeRole } = req.auth!;
    res.json({ user: { userId: user.userId, email: user.email, name: user.name, roles: user.roles }, activeRole });
  });

  v1.get('/journey/template', webClientOnly, (_req, res) => {
    res.json(DEFAULT_TEMPLATE);
  });

  app.use('/api/v1', v1);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
