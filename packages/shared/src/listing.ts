import { sha256Hex } from './sha256';

/**
 * Listing identity (tech spec §4.4, decision log 2026-11-29):
 *   hash = sha256(normalized line1 | unit | zip5)
 * The source URL is NOT part of identity, so the same home captured from Flexmls and Zillow dedupes.
 */

const SUFFIXES: Record<string, string> = {
  STREET: 'ST', STR: 'ST', AVENUE: 'AVE', AV: 'AVE', DRIVE: 'DR', ROAD: 'RD', LANE: 'LN', PLACE: 'PL',
  BOULEVARD: 'BLVD', COURT: 'CT', CIRCLE: 'CIR', PARKWAY: 'PKWY', TRAIL: 'TRL', TERRACE: 'TER',
  HIGHWAY: 'HWY', WAY: 'WAY', LOOP: 'LOOP', SQUARE: 'SQ', PLAZA: 'PLZ', POINT: 'PT', CROSSING: 'XING',
};

const DIRECTIONALS: Record<string, string> = {
  NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W',
  NORTHEAST: 'NE', NORTHWEST: 'NW', SOUTHEAST: 'SE', SOUTHWEST: 'SW',
};

const UNIT_WORDS = ['APARTMENT', 'APT', 'UNIT', 'SUITE', 'STE', 'NUMBER', 'NO', '#', 'BLDG', 'LOT', 'SPC', 'SPACE'];

function clean(s: string): string {
  return s
    .toUpperCase()
    .replace(/#/g, ' # ')
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split "123 Main St Apt 4B" into line1 + unit. An explicit unit wins over one found in line1. */
export function splitUnit(line1: string, explicitUnit?: string): { line1: string; unit: string } {
  const tokens = clean(line1).split(' ');
  let unit = explicitUnit ? clean(explicitUnit).replace(/^(#|APT|UNIT|STE|SUITE)\s*/, '') : '';
  const idx = tokens.findIndex((t, i) => i > 0 && UNIT_WORDS.includes(t));
  let street = tokens;
  if (idx > 0) {
    const found = tokens.slice(idx + 1).filter((t) => t !== '#').join('');
    if (!unit) unit = found;
    street = tokens.slice(0, idx);
  }
  return { line1: street.join(' '), unit: unit.replace(/\s+/g, '') };
}

export function normalizeStreet(line1: string): string {
  return clean(line1)
    .split(' ')
    .map((t, i, all) => {
      if (DIRECTIONALS[t]) return DIRECTIONALS[t];
      // Only abbreviate a suffix when it is the last word (avoid "Court Ave" → "CT AVE").
      if (i === all.length - 1 && SUFFIXES[t]) return SUFFIXES[t];
      return t;
    })
    .join(' ');
}

export function zip5(zip: string): string {
  const m = zip.match(/\d{5}/);
  if (!m) throw new Error(`Invalid ZIP: ${zip}`);
  return m[0];
}

export interface IdentityInput { line1: string; unit?: string; zip: string }

export function listingIdentity(addr: IdentityInput): { line1: string; unit: string; zip: string; canonical: string } {
  const split = splitUnit(addr.line1, addr.unit);
  const line1 = normalizeStreet(split.line1);
  const z = zip5(addr.zip);
  return { line1, unit: split.unit, zip: z, canonical: `${line1}|${split.unit}|${z}` };
}

export function listingHash(addr: IdentityInput): string {
  return sha256Hex(listingIdentity(addr).canonical);
}

/** Alias key for "already captured from this URL" lookups: host + sha256 of the URL without query/hash. */
export function urlAlias(rawUrl: string): { host: string; urlHash: string } {
  const u = new URL(rawUrl);
  const host = u.hostname.replace(/^www\./, '').toLowerCase();
  const path = u.pathname.replace(/\/+$/, '').toLowerCase();
  return { host, urlHash: sha256Hex(`${host}${path}`).slice(0, 32) };
}
