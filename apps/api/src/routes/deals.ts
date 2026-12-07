import { Router, type NextFunction, type Response } from 'express';
import { StartOffer, UpdateOffer } from '@turnnorth/shared';
import { z } from 'zod';
import { requireRole, webClientOnly, type AuthedRequest } from '../middleware/auth';
import { validate } from '../middleware/validate';
import type { DealRepo } from '../repo/deals';

const id = z.string().regex(/^[A-Za-z0-9-]{1,128}$/);
const householdParams = z.object({ householdId: id });
const dealParams = householdParams.extend({ dealId: z.string().uuid() });

export function createDealRouter(repo: DealRepo) {
  const router = Router();

  function send(action: (req: AuthedRequest, userId: string, householdId: string) => Promise<unknown>) {
    return (req: AuthedRequest, res: Response, next: NextFunction) => {
      res.set('Cache-Control', 'private, no-store');
      void action(req, req.auth!.user.userId, req.params.householdId!).then((value) => res.json(value)).catch(next);
    };
  }
  router.get('/buyer/households/:householdId/deals', webClientOnly, requireRole('BUYER'), validate(z.object({ params: householdParams })),
    send((_req, userId, householdId) => repo.getForBuyer(userId, householdId)));
  router.get('/realtor/households/:householdId/deals', webClientOnly, requireRole('REALTOR'), validate(z.object({ params: householdParams })),
    send((_req, userId, householdId) => repo.getForRealtor(userId, householdId)));
  router.post('/realtor/households/:householdId/deals', webClientOnly, requireRole('REALTOR'),
    validate(z.object({ params: householdParams, body: StartOffer })),
    send((req, userId, householdId) => repo.start(userId, householdId, req.body)));
  router.patch('/realtor/households/:householdId/deals/:dealId', webClientOnly, requireRole('REALTOR'),
    validate(z.object({ params: dealParams, body: UpdateOffer })),
    send((req, userId, householdId) => repo.update(userId, householdId, req.params.dealId!.toLowerCase(), req.body)));
  return router;
}
