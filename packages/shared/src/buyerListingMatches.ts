import type { BuyerOnboardingInput } from './householdOnboarding';
import type { ListingReaction } from './listingActions';
import type { ZillowFeedEntry } from './zillow';

export type BuyerListingSort = 'Best matches' | 'Newest';

const normalize = (value: string) => value.trim().toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');

function matchingArea(address: string | undefined, locations: string[]) {
  if (!address) return undefined;

  // Only use a ZIP or a clearly separated city. A street name can contain a city name.
  const parts = address.split(',').map((part) => part.trim());
  const lastPart = parts.at(-1) ?? '';
  const separateZip = /^\d{5}(?:-\d{4})?$/.test(lastPart);
  const state = separateZip ? parts.at(-2) ?? '' : lastPart;
  const city = parts.length >= (separateZip ? 4 : 3) && /^[a-z]{2}(?:\s+\d{5}(?:-\d{4})?)?$/i.test(state)
    ? parts.at(separateZip ? -3 : -2)
    : undefined;
  const zip = /\b([a-z]{2})[\s,]+(\d{5})(?:-\d{4})?\s*$/i.exec(address)?.[2];
  return locations.find((area) => {
    const preferred = normalize(area);
    return preferred === zip || Boolean(city && preferred === normalize(city));
  });
}

export function rankBuyerListings(
  listings: readonly ZillowFeedEntry[],
  preferences: BuyerOnboardingInput['preferences'] | undefined,
  reactions: Readonly<Partial<Record<string, ListingReaction>>> = {},
  sort: BuyerListingSort = 'Best matches',
) {
  const matches = listings.map((listing) => {
    const reaction = reactions[listing.listingId];
    const passed = reaction === 'pass';
    const area = matchingArea(listing.address, preferences?.locations ?? []);
    const bedMinimum = preferences?.bedsMin;
    const bathMinimum = preferences?.bathsMin;
    const bedsFit = bedMinimum !== undefined && bedMinimum > 0 && listing.beds >= bedMinimum;
    const bathsFit = bathMinimum !== undefined && bathMinimum > 0 && listing.baths >= bathMinimum;
    const reasons: string[] = [];
    if (reaction === 'love') reasons.push('You loved this home');
    if (reaction === 'maybe') reasons.push('You marked it Maybe');
    if (area) reasons.push(`In a preferred area (${area})`);
    if (bedsFit && bathsFit) reasons.push('Meets your bed and bath minimums');
    else if (bedsFit) reasons.push('Meets your bedroom minimum');
    else if (bathsFit) reasons.push('Meets your bathroom minimum');

    const score = (reaction === 'love' ? 8 : reaction === 'maybe' ? 1 : 0)
      + (area ? 3 : 0)
      + (bedMinimum ? bedsFit ? 2 : -2 : 0)
      + (bathMinimum ? bathsFit ? 2 : -2 : 0);

    return { listing, score, passed, reason: passed ? 'You passed on this home.' : reasons.join(' · ') || undefined };
  });

  return matches.sort((a, b) => {
    if (sort === 'Best matches') {
      if (a.passed !== b.passed) return Number(a.passed) - Number(b.passed);
      if (a.score !== b.score) return b.score - a.score;
    }
    return Date.parse(b.listing.sentAt) - Date.parse(a.listing.sentAt)
      || a.listing.listingId.localeCompare(b.listing.listingId);
  }).map(({ listing, reason }) => ({ listing, reason }));
}
