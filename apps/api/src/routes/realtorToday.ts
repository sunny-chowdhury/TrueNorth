import { Router, type NextFunction, type Response } from 'express';
import type { RealtorTodayItem, RealtorTodayState } from '@truenorth/shared';
import { requireRole, webClientOnly, type AuthedRequest } from '../middleware/auth';
import type { ListingActionsRepo } from '../repo/listingActions';
import type { MessagingRepo } from '../repo/messaging';
import type { RealtorPipelineRepo } from '../repo/realtorPipeline';

export function createRealtorTodayRouter({ pipeline, listingActions, messaging }: {
  pipeline: RealtorPipelineRepo; listingActions: ListingActionsRepo; messaging?: MessagingRepo;
}) {
  const router = Router();
  async function today(userId: string): Promise<RealtorTodayState> {
    const [buyers, tours, threads] = await Promise.all([
      pipeline.listBuyers(userId),
      listingActions.listRealtorTours(userId),
      messaging?.listThreads({ userId, role: 'REALTOR' }) ?? [],
    ]);
    const activeBuyers = new Map(buyers.filter((buyer) => !buyer.onboardingRequired)
      .map((buyer) => [buyer.householdId, buyer]));
    const buyersByThread = new Map([...activeBuyers.values()].filter((buyer) => buyer.threadId)
      .map((buyer) => [buyer.threadId, buyer]));
    const items: RealtorTodayItem[] = [];
    for (const tour of tours) {
      const buyer = activeBuyers.get(tour.householdId);
      if (tour.status !== 'requested' || !buyer) continue;
      items.push({ kind: 'tour', householdId: buyer.householdId, buyerName: buyer.displayName,
        listingId: tour.listingId, propertyId: tour.listing.propertyId, availability: tour.requestedTime });
    }
    for (const thread of threads) {
      const buyer = buyersByThread.get(thread.id);
      if (!buyer || thread.unreadCount === 0 || !thread.canSend) continue;
      items.push({ kind: 'message', householdId: buyer.householdId, buyerName: buyer.displayName, unreadCount: thread.unreadCount });
    }
    for (const buyer of activeBuyers.values()) {
      if (buyer.stage !== 'get_ready' || buyer.paused) continue;
      items.push({ kind: 'readiness', householdId: buyer.householdId, buyerName: buyer.displayName, nextAction: buyer.nextAction });
    }
    return { items };
  }

  router.get('/realtor/today', webClientOnly, requireRole('REALTOR'), (req: AuthedRequest, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'private, no-store');
    void today(req.auth!.user.userId).then((state) => res.json(state)).catch(next);
  });
  return router;
}
