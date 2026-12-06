import type { BuyerOnboardingInput } from './householdOnboarding';
import type { StageKey } from './journey/template';
import type { ListingReaction } from './listingActions';
import type { ZillowFeedEntry } from './zillow';

export interface PipelineBuyer {
  householdId: string;
  displayName: string;
  stage: StageKey | null;
  paused: boolean;
  onboardingRequired: boolean;
  nextAction: string;
  threadId: string | null;
}

export interface RealtorBuyerWorkspace extends PipelineBuyer {
  preferences: BuyerOnboardingInput['preferences'] | null;
  listings: Array<{ listing: ZillowFeedEntry; reactions: Partial<Record<ListingReaction, number>> }>;
}
