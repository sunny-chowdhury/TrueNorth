import { Router } from 'express';
import type { HealthResponse } from '@truenorth/shared';
import { authenticate, type AuthenticatedRequest } from '../middleware/auth';
import { config } from '../utils/config';

const router = Router();

export function health(): HealthResponse {
  return {
    status: 'healthy',
    service: 'api',
    env: config.env,
    version: config.version,
    timestamp: new Date().toISOString(),
  };
}

// Reachable through CloudFront (/api/*) for end-to-end smoke tests.
router.get('/health', (_req, res) => res.json(health()));

// Placeholder until users/me lands with the M0 auth work.
router.get('/whoami', authenticate, (req: AuthenticatedRequest, res) => {
  res.json({ sub: req.auth?.sub, email: req.auth?.email });
});

export default router;
