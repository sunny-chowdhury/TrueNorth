import { listingReactions, TOUR_FOLLOW_UP_TEXT_LIMIT, tourResponseStatuses } from '@turnnorth/shared';
import { Router, type NextFunction, type Response } from 'express';
import { z } from 'zod';
import { requireRole, webClientOnly, type AuthedRequest } from '../middleware/auth';
import { validate } from '../middleware/validate';
import type { ListingActionsRepo } from '../repo/listingActions';

const resourceId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const householdParams = z.object({ householdId: resourceId });
const listingParams = householdParams.extend({ listingId: resourceId });
const reactionsBody = z.object({ reaction: z.enum(listingReactions).nullable() }).strict();
const tourText = z.string().trim().min(1).max(300);
const tourRequestBody = z.object({ requestedTime: tourText.optional() }).strict().default({});
const confirmedTime = z.string().datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)))
  .transform((value) => new Date(value).toISOString());
const tourResponseBody = z.object({ status: z.enum(tourResponseStatuses), response: tourText, scheduledAt: confirmedTime.optional() }).strict()
  .refine(({ status, scheduledAt }) => status === 'scheduled' || scheduledAt === undefined, {
    message: 'Only a confirmed tour can have a scheduled time.',
    path: ['scheduledAt'],
  });
const tourFollowUpBody = z.object({ text: z.string().trim().min(1).max(TOUR_FOLLOW_UP_TEXT_LIMIT) }).strict();

function action(run: (userId: string, req: AuthedRequest) => Promise<unknown>) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    void run(req.auth!.user.userId, req).then((result) => {
      res.set('Cache-Control', 'private, no-store').json(result);
    }).catch(next);
  };
}

export function createListingActionsRouter(repo: ListingActionsRepo) {
  const router = Router();
  router.get('/households/:householdId/listing-actions', webClientOnly, requireRole('BUYER'), validate(z.object({ params: householdParams })),
    action((userId, req) => repo.getBuyerActions(userId, req.params.householdId!)));
  router.put('/households/:householdId/feed/:listingId/reaction', webClientOnly, requireRole('BUYER'), validate(z.object({ params: listingParams, body: reactionsBody })),
    action(async (userId, req) => ({ reaction: await repo.setReaction(userId, req.params.householdId!, req.params.listingId!, req.body.reaction) })));
  router.post('/households/:householdId/feed/:listingId/tour', webClientOnly, requireRole('BUYER'), validate(z.object({ params: listingParams, body: tourRequestBody })),
    action(async (userId, req) => ({ tour: await repo.requestTour(userId, req.params.householdId!, req.params.listingId!, req.body) })));
  router.put('/households/:householdId/feed/:listingId/tour/feedback', webClientOnly, requireRole('BUYER'),
    validate(z.object({ params: listingParams, body: tourFollowUpBody })),
    action(async (userId, req) => ({ tour: await repo.saveTourFollowUp(userId, req.params.householdId!, req.params.listingId!, 'buyerFeedback', req.body.text) })));
  router.get('/realtor/tours', webClientOnly, requireRole('REALTOR'), action(async (userId) => ({ tours: await repo.listRealtorTours(userId) })));
  router.get('/realtor/households/:householdId/tours', webClientOnly, requireRole('REALTOR'), validate(z.object({ params: householdParams })),
    action(async (userId, req) => ({ tours: await repo.listHouseholdTours(userId, req.params.householdId!) })));
  router.patch('/realtor/tours/:householdId/:listingId', webClientOnly, requireRole('REALTOR'), validate(z.object({ params: listingParams, body: tourResponseBody })),
    action(async (userId, req) => ({ tour: await repo.respondToTour(userId, req.params.householdId!, req.params.listingId!, req.body) })));
  router.put('/realtor/tours/:householdId/:listingId/next-step', webClientOnly, requireRole('REALTOR'),
    validate(z.object({ params: listingParams, body: tourFollowUpBody })),
    action(async (userId, req) => ({ tour: await repo.saveTourFollowUp(userId, req.params.householdId!, req.params.listingId!, 'realtorNextStep', req.body.text) })));
  return router;
}
