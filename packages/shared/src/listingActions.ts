import type { GateResult } from './journey/engine';
import type { ZillowFeedEntry } from './zillow';

export const listingReactions = ['love', 'maybe', 'pass'] as const;
export type ListingReaction = typeof listingReactions[number];

export type TourGate = GateResult | { allowed: false; reason: 'TOURS_UNAVAILABLE'; message: string };
export const tourResponseStatuses = ['scheduled', 'declined'] as const;
export type TourResponseStatus = typeof tourResponseStatuses[number];

export interface TourRequest {
  householdId: string;
  listingId: string;
  buyerName: string;
  listing: ZillowFeedEntry;
  status: 'requested' | TourResponseStatus;
  requestedAt: string;
  requestedTime?: string;
  response?: string;
  respondedAt?: string;
}

export interface BuyerListingActionState {
  gate: TourGate;
  reactions: Record<string, ListingReaction>;
  tours: Record<string, TourRequest>;
}
