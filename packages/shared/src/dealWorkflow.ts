import { z } from 'zod';
import type { StageKey } from './journey/template';
import { DealStatus } from './schemas';

export const dealDateKinds = ['offer_expiration', 'inspection', 'financing', 'closing'] as const;
export type DealDateKind = typeof dealDateKinds[number];
export const dealDateLabels: Record<DealDateKind, string> = {
  offer_expiration: 'Offer expiration',
  inspection: 'Inspection deadline',
  financing: 'Financing deadline',
  closing: 'Closing date',
};

export const dealStatusLabels: Record<DealStatus, string> = {
  drafting: 'Drafting',
  submitted: 'Submitted',
  countered: 'Countered',
  accepted: 'Accepted',
  not_accepted: 'Not accepted',
  withdrawn: 'Withdrawn',
  cancelled: 'Cancelled',
  closed: 'Closed',
};

const successors: Record<DealStatus, readonly DealStatus[]> = {
  drafting: ['submitted', 'withdrawn'],
  submitted: ['countered', 'accepted', 'not_accepted', 'withdrawn'],
  countered: ['submitted', 'accepted', 'not_accepted', 'withdrawn'],
  accepted: ['cancelled'],
  not_accepted: [],
  withdrawn: [],
  cancelled: [],
  closed: [],
};

export const offerStatusChoices = (status: DealStatus) => successors[status];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(value + 'T00:00:00.000Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}, 'Enter a valid calendar date');

const offerPrice = z.number().finite().int().positive().max(100_000_000);
const dates = z.object({
  offer_expiration: day.optional(),
  inspection: day.optional(),
  financing: day.optional(),
  closing: day.optional(),
}).strict();

export const StartOffer = z.object({
  requestId: z.string().uuid(),
  propertyAddress: z.string().trim().min(3).max(200),
  offerPrice: offerPrice.optional(),
  dates: dates.default({}),
}).strict();
export type StartOffer = z.input<typeof StartOffer>;

export const UpdateOffer = z.object({
  version: z.number().int().min(1),
  status: DealStatus.optional(),
  offerPrice: offerPrice.nullable().optional(),
  dates: dates.optional(),
}).strict().refine(({ status, offerPrice, dates }) => status !== undefined || offerPrice !== undefined || dates !== undefined,
  'Include a status, price, or dates to update');
export type UpdateOffer = z.infer<typeof UpdateOffer>;

export interface OfferDeal {
  householdId: string;
  dealId: string;
  propertyAddress: string;
  offerPrice?: number | null;
  dates: Partial<Record<DealDateKind, string>>;
  status: DealStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface DealWorkspace {
  stage: StageKey | null;
  canStartOffer: boolean;
  activeDeal: OfferDeal | null;
  pastDeals: OfferDeal[];
}

export interface DealDeadline {
  householdId: string;
  buyerName: string;
  dealId: string;
  kind: DealDateKind;
  dueOn: string;
  propertyAddress: string;
}
