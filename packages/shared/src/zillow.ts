import { z } from 'zod';

const hosts = new Set(['zillow.com', 'www.zillow.com']);
const propertyPath = /^\/homedetails\/(?:[^/]+\/)?([1-9]\d{0,19})_zpid\/?$/;

export function parseZillowListingUrl(input: string): { url: string; propertyId: string } | undefined {
  // URL parsing normalizes the authority. Reject syntax that some user agents interpret loosely.
  if (/[\\\u0000-\u0020\u007f]/.test(input)) return undefined;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || !hosts.has(url.hostname) || url.username || url.password || url.port) return undefined;
  const propertyId = propertyPath.exec(url.pathname)?.[1];
  if (!propertyId) return undefined;
  url.search = '';
  url.hash = '';
  return { url: url.href, propertyId };
}

const captureFields = z.object({
  householdId: z.string().min(1).max(128),
  url: z.string().trim().min(1).max(2048),
  propertyId: z.string().trim().regex(/^[1-9]\d{0,19}$/, 'Enter a numeric Zillow property ID'),
  beds: z.number().int().min(0).max(100),
  baths: z.number().min(0).max(100).multipleOf(0.25),
  sqft: z.number().int().min(1).max(1_000_000),
});

const listingPhoto = z.string().trim().max(2048).url().refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && !/(^|\.)zillow(?:static)?\.com$/i.test(url.hostname);
  } catch {
    return false;
  }
}, 'Use an HTTPS photo URL from your brokerage or a licensed source.');

const listingPresentation = {
  address: z.string().trim().min(3).max(200).optional(),
  photoUrl: listingPhoto.optional(),
};

export const ZillowCaptureSchema = captureFields.strict().transform((input, context) => {
  const listing = parseZillowListingUrl(input.url);
  if (!listing) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['url'], message: 'Enter an HTTPS Zillow property detail URL' });
    return z.NEVER;
  }
  if (listing.propertyId !== input.propertyId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['propertyId'], message: 'The property ID must match the listing URL' });
    return z.NEVER;
  }
  return { ...input, url: listing.url };
});
export const RealtorListingSchema = captureFields.omit({ propertyId: true }).extend({
  ...listingPresentation,
  address: listingPresentation.address.unwrap(),
}).strict().transform((input, context) => {
  const listing = parseZillowListingUrl(input.url);
  if (!listing) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['url'], message: 'Enter an HTTPS Zillow property detail URL' });
    return z.NEVER;
  }
  return { ...input, ...listing };
});

export type ZillowCapture = z.infer<typeof ZillowCaptureSchema> & {
  address?: string;
  photoUrl?: string;
};

export const ZillowFeedEntrySchema = z.object({
  ...listingPresentation,
  householdId: z.string().min(1),
  listingId: z.string().min(1),
  url: z.string().refine((url) => Boolean(parseZillowListingUrl(url))),
  propertyId: z.string().regex(/^[1-9]\d{0,19}$/),
  beds: z.number(),
  baths: z.number(),
  sqft: z.number(),
  sentAt: z.string().datetime(),
});
export type ZillowFeedEntry = z.infer<typeof ZillowFeedEntrySchema>;
