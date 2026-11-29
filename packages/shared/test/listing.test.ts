import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { listingHash, listingIdentity, normalizeStreet, sha256Hex, splitUnit, urlAlias } from '../src';

describe('sha256Hex', () => {
  it.each(['', 'abc', 'True North', '7342 E SAGUARO VISTA DR||85255', 'é unicode ✓', 'x'.repeat(1000)])(
    'matches node crypto for %j',
    (s) => {
      expect(sha256Hex(s)).toBe(createHash('sha256').update(s, 'utf8').digest('hex'));
    },
  );
});

describe('normalizeStreet', () => {
  it('abbreviates directionals and a trailing suffix', () => {
    expect(normalizeStreet('7342 East Saguaro Vista Drive')).toBe('7342 E SAGUARO VISTA DR');
  });
  it('does not abbreviate a suffix word in the middle of the name', () => {
    expect(normalizeStreet('100 Court Avenue')).toBe('100 COURT AVE');
  });
  it('strips punctuation and extra spaces', () => {
    expect(normalizeStreet('  2918 N.  47th Pl. ')).toBe('2918 N 47TH PL');
  });
});

describe('splitUnit', () => {
  it('pulls a unit out of line1', () => {
    expect(splitUnit('1105 E Desert Willow Ln Apt 4B')).toEqual({ line1: '1105 E DESERT WILLOW LN', unit: '4B' });
    expect(splitUnit('1105 E Desert Willow Ln #12')).toEqual({ line1: '1105 E DESERT WILLOW LN', unit: '12' });
  });
  it('prefers an explicit unit', () => {
    expect(splitUnit('1105 E Desert Willow Ln Unit 3', '# 7')).toEqual({ line1: '1105 E DESERT WILLOW LN', unit: '7' });
  });
});

describe('listingHash', () => {
  it('dedupes the same home written differently on two sites', () => {
    const flexmls = listingHash({ line1: '7342 E Saguaro Vista Dr', zip: '85255' });
    const zillow = listingHash({ line1: '7342 East Saguaro Vista Drive', zip: '85255-1234' });
    expect(flexmls).toBe(zillow);
    expect(flexmls).toHaveLength(64);
  });
  it('separates units in the same building', () => {
    expect(listingHash({ line1: '500 W Main St', unit: '101', zip: '85201' }))
      .not.toBe(listingHash({ line1: '500 W Main St', unit: '102', zip: '85201' }));
  });
  it('exposes the canonical identity string', () => {
    expect(listingIdentity({ line1: '2918 N 47th Place', zip: '85018' }).canonical).toBe('2918 N 47TH PL||85018');
  });
  it('rejects a bad ZIP', () => {
    expect(() => listingHash({ line1: '1 Main St', zip: 'abc' })).toThrow(/Invalid ZIP/);
  });
});

describe('urlAlias', () => {
  it('ignores www, query strings and trailing slashes', () => {
    const a = urlAlias('https://www.zillow.com/homedetails/7342-E-Saguaro/123_zpid/?utm=x');
    const b = urlAlias('https://zillow.com/homedetails/7342-E-Saguaro/123_zpid');
    expect(a).toEqual(b);
    expect(a.host).toBe('zillow.com');
  });
});
