export type RealtorTodayItem =
  | { kind: 'tour'; householdId: string; buyerName: string; listingId: string; propertyId: string; availability?: string }
  | { kind: 'message'; householdId: string; buyerName: string; unreadCount: number }
  | { kind: 'readiness'; householdId: string; buyerName: string; nextAction: string };

export interface RealtorTodayState {
  items: RealtorTodayItem[];
}
