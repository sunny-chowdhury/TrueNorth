import { Router, type NextFunction, type Response } from 'express';
import { ReadinessAction } from '@turnnorth/shared';
import { z } from 'zod';
import { requireRole, webClientOnly, type AuthedRequest } from '../middleware/auth';
import { validate } from '../middleware/validate';
import type { HouseholdReadinessRepo } from '../repo/householdReadiness';

const params = z.object({ householdId: z.string().regex(/^[A-Za-z0-9-]{1,128}$/) });

export function createHouseholdReadinessRouter(repo: HouseholdReadinessRepo) {
  const router = Router();

  function send(action: (req: AuthedRequest, userId: string, householdId: string) => Promise<unknown>) {
    return (req: AuthedRequest, res: Response, next: NextFunction) => {
      res.set('Cache-Control', 'private, no-store');
      void action(req, req.auth!.user.userId, req.params.householdId!)
        .then((readiness) => res.json({ readiness })).catch(next);
    };
  }

  router.get('/buyer/households/:householdId/readiness', webClientOnly, requireRole('BUYER'), validate(z.object({ params })),
    send((_req, userId, id) => repo.getBuyer(userId, id)));
  router.get('/realtor/households/:householdId/readiness', webClientOnly, requireRole('REALTOR'), validate(z.object({ params })),
    send((_req, userId, id) => repo.getRealtor(userId, id)));
  router.patch('/realtor/households/:householdId/readiness', webClientOnly, requireRole('REALTOR'),
    validate(z.object({ params, body: z.object({ action: ReadinessAction }).strict() })),
    send((req, userId, id) => repo.record(userId, id, req.body.action)));

  return router;
}
