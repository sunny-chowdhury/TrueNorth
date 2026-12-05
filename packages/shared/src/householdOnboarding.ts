import { z } from 'zod';
import type { StageKey } from './journey/template';

export const buyerConsentVersion = 'buyer-onboarding-v1';

export const InviteBuyerInput = z.object({
  email: z.string().trim().email().max(254).toLowerCase(),
  buyerName: z.string().trim().min(1).max(100).optional(),
}).strict();
export type InviteBuyerInput = z.infer<typeof InviteBuyerInput>;

const buyerPreferences = z.object({
  locations: z.array(z.string().trim().min(1).max(100)).min(1).max(10),
  budgetMin: z.number().int().nonnegative().max(100_000_000).optional(),
  budgetMax: z.number().int().positive().max(100_000_000).optional(),
  bedsMin: z.number().int().min(0).max(20).optional(),
  bathsMin: z.number().min(0).max(20).multipleOf(0.5).optional(),
}).strict().refine((value) => value.budgetMin === undefined || value.budgetMax === undefined || value.budgetMin <= value.budgetMax, {
  path: ['budgetMax'], message: 'Maximum price must be at least the minimum price.',
});

export const BuyerOnboardingInput = z.object({
  consentVersion: z.literal(buyerConsentVersion),
  consents: z.object({ terms: z.literal(true), privacy: z.literal(true), dataSharing: z.literal(true) }).strict(),
  preferences: buyerPreferences,
}).strict();
export type BuyerOnboardingInput = z.infer<typeof BuyerOnboardingInput>;

export type InvitationStatus = 'pending' | 'accepted' | 'expired';
export interface BuyerInvitation {
  id: string;
  email: string;
  buyerName?: string;
  status: InvitationStatus;
  createdAt: string;
  expiresAt: string;
}
export interface BuyerHousehold {
  householdId: string;
  displayName: string;
  realtorName: string;
  onboardingRequired: boolean;
  stage: StageKey | null;
  onboarding: (Omit<BuyerOnboardingInput, 'consentVersion'> & { completedAt: string }) | null;
}
export type InvitedHousehold = Pick<BuyerHousehold, 'householdId' | 'displayName' | 'stage'> & {
  preferences: BuyerOnboardingInput['preferences'];
  completedAt: string;
};
