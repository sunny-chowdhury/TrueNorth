import type { DealDeadline } from './dealWorkflow';

export type RealtorTodayItem =
  | ({ kind: 'deadline'; deadlineKind: DealDeadline['kind']; overdue: boolean } & Omit<DealDeadline, 'kind'>)
  | { kind: 'tour'; householdId: string; buyerName: string; listingId: string; propertyId: string; availability?: string }
  | { kind: 'message'; householdId: string; buyerName: string; unreadCount: number }
  | { kind: 'readiness'; householdId: string; buyerName: string; nextAction: string };

export interface RealtorTodayState {
  items: RealtorTodayItem[];
}
