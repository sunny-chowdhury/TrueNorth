import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { requireRole, webClientOnly, type AuthedRequest } from '../middleware/auth';
import { validate } from '../middleware/validate';
import type { RealtorPipelineRepo } from '../repo/realtorPipeline';

export function createRealtorPipelineRouter(repo: RealtorPipelineRepo) {
  const router = Router();
  router.get('/realtor/pipeline', webClientOnly, requireRole('REALTOR'), (req: AuthedRequest, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'private, no-store');
    void repo.listBuyers(req.auth!.user.userId).then((buyers) => res.json({ buyers })).catch(next);
  });
  router.get('/realtor/households/:householdId', webClientOnly, requireRole('REALTOR'),
    validate(z.object({ params: z.object({ householdId: z.string().regex(/^[A-Za-z0-9-]{1,128}$/) }) })),
    (req: AuthedRequest, res: Response, next: NextFunction) => {
      res.set('Cache-Control', 'private, no-store');
      void repo.getBuyer(req.auth!.user.userId, req.params.householdId!).then((buyer) => res.json({ buyer })).catch(next);
    });
  return router;
}
