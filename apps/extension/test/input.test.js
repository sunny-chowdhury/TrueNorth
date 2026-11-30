import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeListingUrl } from '../src/input.js';

const listingPath = '/homedetails/Example-Home/12345_zpid/';

test('reads a Zillow property ID and strips tracking information', () => {
  assert.deepEqual(normalizeListingUrl(`https://www.zillow.com${listingPath}?utm_source=sample#map`), {
    url: `https://www.zillow.com${listingPath}`,
    propertyId: '12345',
  });
  assert.equal(normalizeListingUrl('https://zillow.com/homedetails/12345_zpid')?.propertyId, '12345');
});

test('rejects other hosts, deceptive authorities, and non-listing URLs', () => {
  for (const url of [
    `https://www.zillow.com.example.test${listingPath}`,
    `https://test.zillow.com${listingPath}`,
    `https://www.zillow.com@example.test${listingPath}`,
    `https://example.test@www.zillow.com${listingPath}`,
    `http://www.zillow.com${listingPath}`,
    `https://zillow.com:444${listingPath}`,
    'https://www.zillow.com/phoenix-az/',
  ]) assert.equal(normalizeListingUrl(url), undefined, url);
});
