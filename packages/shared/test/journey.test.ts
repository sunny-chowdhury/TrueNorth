import { describe, expect, it } from 'vitest';
import {
  advance, checkGate, DEFAULT_TEMPLATE as T, describeTransition, JourneyFacts, manualMove, nextTransition,
} from '../src';

const none: JourneyFacts = {
  consentsComplete: false,
  preferencesMinimum: false,
  buyerAgreementCompleted: false,
  preApprovalProvided: false,
  activeDeal: null,
};

describe('default template', () => {
  it('has seven ordered stages ending at Home!', () => {
    expect(T.stages.map((s) => s.label)).toEqual([
      'Get Started', 'Get Ready', 'Search & Tour', 'Make an Offer', 'Under Contract', 'Closing', 'Home!',
    ]);
    expect(T.stages.map((s) => s.order)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
  it('asks for the Buyer Agency Agreement in Get Ready', () => {
    const ready = T.stages.find((s) => s.key === 'get_ready')!;
    expect(ready.youllSign.map((d) => d.docKind)).toContain('BUYER_AGREEMENT');
  });
});

describe('advance', () => {
  it('does nothing without facts', () => {
    expect(advance({ stage: 'get_started' }, none, T)).toEqual([]);
  });

  it('moves through onboarding into Get Ready', () => {
    const t = advance({ stage: 'get_started' }, { ...none, consentsComplete: true, preferencesMinimum: true }, T);
    expect(t.map((x) => x.to)).toEqual(['get_ready']);
    expect(t[0]!.trigger).toBe('onboarding_complete');
  });

  it('chains stages when several are satisfied at once', () => {
    const facts = { ...none, consentsComplete: true, preferencesMinimum: true, buyerAgreementCompleted: true, preApprovalProvided: true };
    expect(advance({ stage: 'get_started' }, facts, T).map((x) => x.to)).toEqual(['get_ready', 'search_tour']);
  });

  it('needs pre-approval or a Realtor waiver to start touring', () => {
    const signed = { ...none, buyerAgreementCompleted: true };
    expect(advance({ stage: 'get_ready' }, signed, T)).toEqual([]);
    expect(advance({ stage: 'get_ready' }, { ...signed, preApprovalWaived: true }, T).map((x) => x.to)).toEqual(['search_tour']);
  });

  it('walks a Deal from offer to Home!', () => {
    const base = { ...none, buyerAgreementCompleted: true, preApprovalProvided: true };
    const deal = (status: any, extra = {}) => ({ ...base, activeDeal: { status, contingenciesCleared: false, closeRecorded: false, ...extra } });
    expect(advance({ stage: 'search_tour' }, deal('submitted'), T).map((x) => x.to)).toEqual(['make_offer']);
    expect(advance({ stage: 'make_offer' }, deal('accepted'), T).map((x) => x.to)).toEqual(['under_contract']);
    expect(advance({ stage: 'under_contract' }, deal('accepted', { contingenciesCleared: true }), T).map((x) => x.to)).toEqual(['closing']);
    expect(advance({ stage: 'closing' }, deal('closed', { contingenciesCleared: true, closeRecorded: true }), T).map((x) => x.to)).toEqual(['home']);
  });

  it('sends a lost Deal back to Search & Tour and stops there', () => {
    const facts = { ...none, buyerAgreementCompleted: true, preApprovalProvided: true, activeDeal: { status: 'cancelled' as const, contingenciesCleared: false, closeRecorded: false } };
    const t = advance({ stage: 'under_contract' }, facts, T);
    expect(t).toEqual([{ from: 'under_contract', to: 'search_tour', trigger: 'deal_lost', backward: true }]);
    expect(describeTransition(t[0]!, T)).toMatch(/didn't work out/);
  });

  it('never moves a paused Household', () => {
    expect(nextTransition({ stage: 'get_started', paused: true }, { ...none, consentsComplete: true, preferencesMinimum: true }, T)).toBeNull();
  });
});

describe('manualMove', () => {
  it('records a manual backward move', () => {
    expect(manualMove({ stage: 'make_offer' }, 'search_tour', T)).toEqual({ from: 'make_offer', to: 'search_tour', trigger: 'MANUAL', backward: true });
  });
  it('is a no-op to the same stage', () => {
    expect(manualMove({ stage: 'closing' }, 'closing', T)).toBeNull();
  });
});

describe('tour gate', () => {
  it('blocks tours before Search & Tour', () => {
    expect(checkGate('tour_request', { stage: 'get_ready' }, { ...none, buyerAgreementCompleted: true }, T))
      .toMatchObject({ allowed: false, reason: 'STAGE_TOO_EARLY' });
  });
  it('blocks tours without a completed Buyer Agency Agreement (Realtor moved them manually)', () => {
    expect(checkGate('tour_request', { stage: 'search_tour' }, none, T))
      .toMatchObject({ allowed: false, reason: 'BUYER_AGREEMENT_REQUIRED' });
  });
  it('allows tours once signed', () => {
    expect(checkGate('tour_request', { stage: 'search_tour' }, { ...none, buyerAgreementCompleted: true }, T)).toEqual({ allowed: true });
  });
});
