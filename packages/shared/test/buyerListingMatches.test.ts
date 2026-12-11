import { describe, expect, it } from 'vitest';
import { rankBuyerListings } from '../src/buyerListingMatches';
import type { ZillowFeedEntry } from '../src/zillow';

function listing(listingId: string, fields: Partial<ZillowFeedEntry> = {}): ZillowFeedEntry {
  return {
    listingId, householdId: 'household1', propertyId: '12345',
    url: 'https://www.zillow.com/homedetails/12345_zpid/',
    sentAt: '2026-12-01T16:00:00.000Z', beds: 3, baths: 2, sqft: 1500, ...fields,
  };
}

describe('buyer listing matches', () => {
  it('combines real preferences and buyer reactions while retaining passed homes', () => {
    const homes = [
      listing('passed', { address: '10 Main St, Phoenix, AZ 85018' }),
      listing('fewer-beds', { address: '20 Main St, Phoenix, AZ 85018', beds: 1, sentAt: '2026-12-05T16:00:00.000Z' }),
      listing('fits', { address: '30 Main St, Phoenix, AZ 85018' }),
      listing('loved', { address: '40 Main St, Scottsdale, AZ 85251' }),
    ];
    const matches = rankBuyerListings(homes, { locations: ['Phoenix'], bedsMin: 3, bathsMin: 2, budgetMax: 600_000 },
      { passed: 'pass', loved: 'love' });
    expect(matches.map(({ listing }) => listing.listingId)).toEqual(['loved', 'fits', 'fewer-beds', 'passed']);
    expect(matches.map(({ reason }) => reason)).toEqual([
      'You loved this home · Meets your bed and bath minimums',
      'In a preferred area (Phoenix) · Meets your bed and bath minimums',
      'In a preferred area (Phoenix) · Meets your bathroom minimum',
      'You passed on this home.',
    ]);
  });

  it('uses confirmed address fields and keeps homes without match data', () => {
    const matches = rankBuyerListings([
      listing('street-name-only', { address: '10 Phoenix Drive, Glendale, AZ 85301' }),
      listing('legacy'),
      listing('zip', { address: '20 Main St, Phoenix, AZ, 85018-1234' }),
    ], { locations: ['85018', 'Phoenix'], bedsMin: 0 });
    expect(matches.map(({ listing, reason }) => [listing.listingId, reason])).toEqual([
      ['zip', 'In a preferred area (85018)'], ['legacy', undefined], ['street-name-only', undefined],
    ]);
  });

  it('uses sent dates for Newest and ties without dropping or mutating listings', () => {
    const homes = [listing('a'), listing('b', { sentAt: '2026-12-02T16:00:00.000Z' }), listing('c')];
    expect(rankBuyerListings(homes, undefined).map(({ listing }) => listing.listingId)).toEqual(['b', 'a', 'c']);
    expect(rankBuyerListings(homes, undefined, { a: 'love', b: 'pass' }, 'Newest')
      .map(({ listing }) => listing.listingId)).toEqual(['b', 'a', 'c']);
    expect(homes.map(({ listingId }) => listingId)).toEqual(['a', 'b', 'c']);
  });
});
