import { z } from 'zod';

// ---- Roles & enums -------------------------------------------------------

export const UserRole = z.enum(['BUYER', 'REALTOR', 'FIRM_AGENT', 'ADMIN']);
export type UserRole = z.infer<typeof UserRole>;

export const FirmRole = z.enum(['OWNER', 'REALTOR', 'AGENT', 'ASSISTANT']);
export type FirmRole = z.infer<typeof FirmRole>;

export const PairingStatus = z.enum(['invited', 'active', 'paused', 'ended']);
export type PairingStatus = z.infer<typeof PairingStatus>;

export const PairingRole = z.enum(['PRIMARY', 'SECONDARY']);
export type PairingRole = z.infer<typeof PairingRole>;

export const ReactionKind = z.enum(['love', 'maybe', 'pass']);
export type ReactionKind = z.infer<typeof ReactionKind>;

export const ReactionReason = z.enum(['price', 'location', 'layout', 'condition', 'other']);
export type ReactionReason = z.infer<typeof ReactionReason>;

export const EnvelopeStatus = z.enum([
  'draft', 'sent', 'viewed', 'partially_signed', 'completed', 'declined', 'voided', 'expired',
]);
export type EnvelopeStatus = z.infer<typeof EnvelopeStatus>;

export const DocKind = z.enum(['BUYER_AGREEMENT', 'OTHER']);
export type DocKind = z.infer<typeof DocKind>;

export const DealStatus = z.enum([
  'drafting', 'submitted', 'countered', 'accepted', 'not_accepted', 'withdrawn', 'cancelled', 'closed',
]);
export type DealStatus = z.infer<typeof DealStatus>;

/** Deal statuses that mean "this home didn't work out" and send the Household back to Search & Tour. */
export const LOST_DEAL_STATUSES: readonly DealStatus[] = ['not_accepted', 'withdrawn', 'cancelled'];

export const PropertyType = z.enum(['single_family', 'condo', 'townhome', 'multi_family', 'land']);
export type PropertyType = z.infer<typeof PropertyType>;

// ---- Permissions (shared by secondary pairings and firm ACCESS grants) ----

export const Permissions = z.object({
  canView: z.boolean(),
  canPinListings: z.boolean(),
  canSendDocuments: z.boolean(),
  canMessage: z.boolean(),
  canViewFinancials: z.boolean(),
  canEditPreferences: z.boolean(),
});
export type Permissions = z.infer<typeof Permissions>;

export const PRIMARY_REALTOR_PERMISSIONS: Permissions = {
  canView: true,
  canPinListings: true,
  canSendDocuments: true,
  canMessage: true,
  canViewFinancials: false, // still requires the Buyer's sharing toggle
  canEditPreferences: false, // still requires sharing.realtorMayEditDirectly
};

// ---- Core entities --------------------------------------------------------

export const Household = z.object({
  householdId: z.string(),
  displayName: z.string(),
  firmId: z.string().optional(),
  timezone: z.string(),
  members: z.array(z.object({
    userId: z.string(),
    memberRole: z.enum(['OWNER', 'CO_BUYER']),
    canSign: z.boolean(),
  })).min(1),
});
export type Household = z.infer<typeof Household>;

export const Pairing = z.object({
  pairingId: z.string(),
  householdId: z.string(),
  realtorId: z.string(),
  firmId: z.string(),
  role: PairingRole,
  status: PairingStatus,
  permissions: Permissions,
  createdAt: z.string(),
  acceptedAt: z.string().optional(),
  endedAt: z.string().optional(),
  endedReason: z.string().optional(),
});
export type Pairing = z.infer<typeof Pairing>;

export const ListingAddress = z.object({
  line1: z.string().min(1),
  unit: z.string().optional(),
  city: z.string().min(1),
  state: z.string().length(2),
  zip: z.string().regex(/^\d{5}(-\d{4})?$/),
  lat: z.number().optional(),
  lng: z.number().optional(),
});
export type ListingAddress = z.infer<typeof ListingAddress>;

export const ListingFacts = z.object({
  price: z.number().nonnegative().optional(),
  beds: z.number().nonnegative().optional(),
  baths: z.number().nonnegative().optional(),
  sqft: z.number().nonnegative().optional(),
  lotSqft: z.number().nonnegative().optional(),
  yearBuilt: z.number().int().optional(),
  propertyType: PropertyType.optional(),
  hoaMonthly: z.number().nonnegative().optional(),
  status: z.enum(['active', 'pending', 'sold', 'unknown']).optional(),
  mlsId: z.string().optional(),
  features: z.array(z.string()).optional(),
});
export type ListingFacts = z.infer<typeof ListingFacts>;

export const ListingSource = z.object({
  host: z.string(),
  url: z.string().url(),
  capturedAt: z.string(),
  capturedBy: z.string(),
});
export type ListingSource = z.infer<typeof ListingSource>;

export const Listing = z.object({
  hash: z.string().length(64),
  sources: z.array(ListingSource).min(1),
  address: ListingAddress,
  facts: ListingFacts,
  photos: z.array(z.object({ url: z.string().url(), s3Key: z.string().optional(), credit: z.string().optional() })),
  description: z.string().optional(),
  lastCheckedAt: z.string().optional(),
});
export type Listing = z.infer<typeof Listing>;

export const Reaction = z.object({
  householdId: z.string(),
  listingHash: z.string(),
  userId: z.string(),
  reaction: ReactionKind,
  reason: ReactionReason.optional(),
  updatedAt: z.string(),
});
export type Reaction = z.infer<typeof Reaction>;

export const KeyDates = z.object({
  acceptedAt: z.string().optional(),
  inspectionEnd: z.string().optional(),
  appraisalBy: z.string().optional(),
  financingBy: z.string().optional(),
  closeOfEscrow: z.string().optional(),
});
export type KeyDates = z.infer<typeof KeyDates>;

export const Deal = z.object({
  dealId: z.string(),
  householdId: z.string(),
  listingHash: z.string(),
  status: DealStatus,
  offerPrice: z.number().nonnegative().optional(),
  keyDates: KeyDates,
  contingenciesCleared: z.boolean().default(false),
  closeRecorded: z.boolean().default(false),
  closedPrice: z.number().nonnegative().optional(),
});
export type Deal = z.infer<typeof Deal>;
