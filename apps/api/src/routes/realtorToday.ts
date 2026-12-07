import { Router, type NextFunction, type Response } from 'express';
import type { RealtorTodayItem, RealtorTodayState } from '@turnnorth/shared';
import { requireRole, webClientOnly, type AuthedRequest } from '../middleware/auth';
import type { DealRepo } from '../repo/deals';
import type { ListingActionsRepo } from '../repo/listingActions';
import type { MessagingRepo } from '../repo/messaging';
import type { RealtorPipelineRepo } from '../repo/realtorPipeline';

export function createRealtorTodayRouter({ pipeline, listingActions, messaging, deals }: {
  pipeline: RealtorPipelineRepo; listingActions: ListingActionsRepo; messaging?: MessagingRepo; deals?: DealRepo;
}) {
  const router = Router();
  async function today(userId: string): Promise<RealtorTodayState> {
    const [buyers, tours, threads, deadlines] = await Promise.all([
      pipeline.listBuyers(userId),
      listingActions.listRealtorTours(userId),
      messaging?.listThreads({ userId, role: 'REALTOR' }) ?? [],
      deals?.listRealtorDeadlines(userId) ?? [],
    ]);
    const activeBuyers = new Map(buyers.filter((buyer) => !buyer.onboardingRequired)
      .map((buyer) => [buyer.householdId, buyer]));
    const buyersByThread = new Map([...activeBuyers.values()].filter((buyer) => buyer.threadId)
      .map((buyer) => [buyer.threadId, buyer]));
    const phoenixNow = Date.now() - 7 * 60 * 60 * 1000;
    const localDay = new Date(phoenixNow).toISOString().slice(0, 10);
    const nextWeek = new Date(phoenixNow + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const items: RealtorTodayItem[] = deadlines.filter((deadline) => deadline.dueOn <= nextWeek)
      .map(({ kind: deadlineKind, ...deadline }) => ({
        kind: 'deadline', deadlineKind, overdue: deadline.dueOn < localDay, ...deadline,
      }));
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
