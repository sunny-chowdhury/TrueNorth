import { Router, type NextFunction, type Response } from 'express';
import { FOLLOW_UP_WINDOW_MS, type RealtorFollowUp, type RealtorTodayItem, type RealtorTodayState } from '@turnnorth/shared';
import { requireRole, webClientOnly, type AuthedRequest } from '../middleware/auth';
import type { DealRepo } from '../repo/deals';
import type { ListingActionsRepo } from '../repo/listingActions';
import type { MessagingRepo } from '../repo/messaging';
import type { RealtorPipelineRepo } from '../repo/realtorPipeline';

export function createRealtorTodayRouter({ pipeline, listingActions, messaging, deals }: {
  pipeline: RealtorPipelineRepo; listingActions: ListingActionsRepo; messaging?: MessagingRepo; deals?: DealRepo;
}) {
  const router = Router();
  async function today(userId: string, includeFollowUps: boolean): Promise<RealtorTodayState> {
    const now = Date.now();
    const recentStart = now - FOLLOW_UP_WINDOW_MS;
    const [buyers, tours, threads, deadlines] = await Promise.all([
      pipeline.listBuyers(userId, includeFollowUps ? { recentLoves: { from: recentStart, to: now } } : undefined),
      listingActions.listRealtorTours(userId),
      messaging?.listThreads({ userId, role: 'REALTOR' },
        includeFollowUps ? { buyerReplySince: new Date(recentStart).toISOString() } : undefined) ?? [],
      deals?.listRealtorDeadlines(userId) ?? [],
    ]);
    const activeBuyers = new Map(buyers.filter((buyer) => !buyer.onboardingRequired)
      .map((buyer) => [buyer.householdId, buyer]));
    const buyersByThread = new Map([...activeBuyers.values()].filter((buyer) => buyer.threadId)
      .map((buyer) => [buyer.threadId, buyer]));
    const phoenixNow = now - 7 * 60 * 60 * 1000;
    const localDay = new Date(phoenixNow).toISOString().slice(0, 10);
    const nextWeek = new Date(phoenixNow + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const items: RealtorTodayItem[] = deadlines.filter((deadline) => deadline.dueOn <= nextWeek)
      .map(({ kind: deadlineKind, ...deadline }) => ({
        kind: 'deadline', deadlineKind, overdue: deadline.dueOn < localDay, ...deadline,
      }));
    const pendingTours = new Map<string, number>();
    for (const tour of tours) {
      const buyer = activeBuyers.get(tour.householdId);
      if (tour.status !== 'requested' || !buyer) continue;
      pendingTours.set(tour.householdId, (pendingTours.get(tour.householdId) ?? 0) + 1);
      items.push({ kind: 'tour', householdId: buyer.householdId, buyerName: buyer.displayName,
        listingId: tour.listingId, propertyId: tour.listing.propertyId, availability: tour.requestedTime });
    }
    const recentReplies = new Set<string>();
    for (const thread of threads) {
      const buyer = buyersByThread.get(thread.id);
      if (!buyer || !thread.canSend) continue;
      const lastMessageAt = Date.parse(thread.lastMessageAt ?? '');
      if (thread.latestBuyerReply && lastMessageAt >= recentStart && lastMessageAt <= now) recentReplies.add(buyer.householdId);
      if (thread.unreadCount === 0) continue;
      items.push({ kind: 'message', householdId: buyer.householdId, buyerName: buyer.displayName, unreadCount: thread.unreadCount });
    }
    for (const buyer of activeBuyers.values()) {
      if (buyer.stage !== 'get_ready' || buyer.paused) continue;
      items.push({ kind: 'readiness', householdId: buyer.householdId, buyerName: buyer.displayName, nextAction: buyer.nextAction });
    }
    if (!includeFollowUps) return { items };
    const followUps: RealtorFollowUp[] = [];
    for (const buyer of activeBuyers.values()) {
      if (buyer.paused) continue;
      const pending = pendingTours.get(buyer.householdId) ?? 0;
      const recentBuyerReply = recentReplies.has(buyer.householdId);
      const recentLovedHomes = buyer.recentLovedHomes ?? 0;
      if (pending || recentBuyerReply || recentLovedHomes) {
        followUps.push({ householdId: buyer.householdId, buyerName: buyer.displayName,
          pendingTours: pending, recentBuyerReply, recentLovedHomes });
      }
    }
    followUps.sort((a, b) => Number(b.pendingTours > 0) - Number(a.pendingTours > 0)
      || Number(b.recentBuyerReply) - Number(a.recentBuyerReply) || b.pendingTours - a.pendingTours
      || b.recentLovedHomes - a.recentLovedHomes || a.buyerName.localeCompare(b.buyerName));
    return { items, followUps };
  }

  router.get('/realtor/today', webClientOnly, requireRole('REALTOR'), (req: AuthedRequest, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'private, no-store');
    void today(req.auth!.user.userId, req.query.include === 'follow-ups').then((state) => res.json(state)).catch(next);
  });
  return router;
}
