import { describe, expect, it } from 'vitest';
import { keys } from '../src';

describe('keys', () => {
  it('builds household-partitioned keys', () => {
    expect(keys.pairing('h1', 'r1', 'p1')).toEqual({ PK: 'HH#h1', SK: 'PAIRING#r1#p1' });
    expect(keys.activeLock('h1', 'r1')).toEqual({ PK: 'HH#h1', SK: 'ACTIVE#r1' });
    expect(keys.feedItem('h1', 'abc')).toEqual({ PK: 'HH#h1', SK: 'FEED#abc' });
    expect(keys.reaction('h1', 'abc', 'u1')).toEqual({ PK: 'HH#h1', SK: 'REACT#abc#u1' });
  });
  it('sorts pipeline items by stage order then entry time', () => {
    const a = keys.journeyByRealtor('r1', 3, '2026-11-01T00:00:00Z', 'h1').GSI2SK;
    const b = keys.journeyByRealtor('r1', 10, '2026-10-01T00:00:00Z', 'h2').GSI2SK;
    expect(a < b).toBe(true);
  });
  it('lowercases emails in the email index', () => {
    expect(keys.userByEmail('Maria@Example.com', 'u1').GSI1PK).toBe('EMAIL#maria@example.com');
  });
  it('pads attention priority so string sort matches numeric sort', () => {
    expect(keys.attention('r1', 'DEADLINE', 5, 'x').SK).toBe('ATTN#DEADLINE#005#x');
  });
});
