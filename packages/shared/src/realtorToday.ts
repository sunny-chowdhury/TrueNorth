import type { DealDeadline } from './dealWorkflow';

export type RealtorTodayItem =
  | ({ kind: 'deadline'; deadlineKind: DealDeadline['kind']; overdue: boolean } & Omit<DealDeadline, 'kind'>)
  | { kind: 'tour'; householdId: string; buyerName: string; listingId: string; propertyId: string; availability?: string }
  | { kind: 'message'; householdId: string; buyerName: string; unreadCount: number }
  | { kind: 'readiness'; householdId: string; buyerName: string; nextAction: string };

export const FOLLOW_UP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface RealtorFollowUp {
  householdId: string;
  buyerName: string;
  pendingTours: number;
  recentBuyerReply: boolean;
  recentLovedHomes: number;
}

export function followUpReason({ pendingTours, recentBuyerReply, recentLovedHomes }: RealtorFollowUp) {
  const reasons = [
    pendingTours === 1 ? '1 tour request pending' : pendingTours > 1 ? `${pendingTours} tour requests pending` : '',
    recentBuyerReply ? 'Sent a message in the last 7 days' : '',
    recentLovedHomes === 1 ? 'Loved 1 home in the last 7 days'
      : recentLovedHomes > 1 ? `Loved ${recentLovedHomes} homes in the last 7 days` : '',
  ];
  return reasons.filter(Boolean).join(' · ');
}

export interface RealtorTodayState {
  items: RealtorTodayItem[];
  followUps?: RealtorFollowUp[];
}
