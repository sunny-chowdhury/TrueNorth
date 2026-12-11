import { RealtorListingSchema, ZillowCapture, ZillowCaptureSchema } from '@turnnorth/shared';
import { NextFunction, Response, Router } from 'express';
import { z } from 'zod';
import { AuthedRequest, requireRole, webClientOnly } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { ZillowFeedRepo } from '../repo/zillowFeed';
import { AppError } from '../utils/errors';

function extensionOnly(req: AuthedRequest, _res: Response, next: NextFunction) {
  if (req.auth?.client !== 'extension') return next(new AppError('Extension sign-in required', 403, 'EXTENSION_SCOPE'));
  next();
}

export function createZillowFeedRouter(repo: ZillowFeedRepo) {
  const router = Router();
  router.get('/extension/buyers', extensionOnly, requireRole('REALTOR'), async (req: AuthedRequest, res, next) => {
    try {
      res.set('Cache-Control', 'no-store').json({ buyers: await repo.listCaptureBuyers(req.auth!.user.userId) });
    } catch (error) {
      next(error);
    }
  });
  async function send(req: AuthedRequest, res: Response, next: NextFunction) {
    try {
      const result = await repo.sendListing(req.auth!.user.userId, req.body as ZillowCapture);
      res.status(result.alreadySent ? 200 : 201).set('Cache-Control', 'no-store').json(result);
    } catch (error) {
      next(error);
    }
  }
  router.post('/extension/listings', extensionOnly, requireRole('REALTOR'),
    validate(z.object({ body: ZillowCaptureSchema })), send);
  router.post('/realtor/listings', webClientOnly, requireRole('REALTOR'),
    validate(z.object({ body: RealtorListingSchema })), send);
  router.get('/buyer/feed', webClientOnly, requireRole('BUYER'), async (req: AuthedRequest, res, next) => {
    try {
      res.set('Cache-Control', 'no-store').json({ items: await repo.getBuyerFeed(req.auth!.user.userId) });
    } catch (error) {
      next(error);
    }
  });
  return router;
}
