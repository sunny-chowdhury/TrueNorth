import { DealStatus, LOST_DEAL_STATUSES } from '../schemas';
import { GateKey, JourneyTemplate, StageDef, StageKey } from './template';

/**
 * Journey engine (functional spec §4B.4, tech spec §9.4).
 * Pure: given the Household's current stage and the facts the system knows, decide the next stage.
 * The worker's journey consumer gathers facts, calls `advance`, and writes JOURNEY + STAGEEV# items.
 */

export interface JourneyFacts {
  consentsComplete: boolean;
  preferencesMinimum: boolean;
  buyerAgreementCompleted: boolean;
  preApprovalProvided: boolean;
  /** Realtor chose to let the Buyer start touring before the pre-approval arrives. */
  preApprovalWaived?: boolean;
  activeDeal?: { status: DealStatus; contingenciesCleared: boolean; closeRecorded: boolean } | null;
}

export interface JourneyState {
  stage: StageKey;
  paused?: boolean;
}

export interface Transition {
  from: StageKey;
  to: StageKey;
  /** Rule id that fired, for the STAGEEV# record and the Buyer-facing explanation. */
  trigger: string;
  /** True when the Household is moving backwards (e.g. a lost deal). */
  backward: boolean;
}

type Rule = { id: string; from: StageKey[]; to: StageKey; when: (f: JourneyFacts) => boolean };

const OFFER_ACTIVE: DealStatus[] = ['drafting', 'submitted', 'countered'];

/** Ordered: the first matching rule wins for a given evaluation step. Lost-deal rules come first. */
const RULES: Rule[] = [
  {
    id: 'deal_lost',
    from: ['make_offer', 'under_contract', 'closing'],
    to: 'search_tour',
    when: (f) => !!f.activeDeal && LOST_DEAL_STATUSES.includes(f.activeDeal.status),
  },
  {
    id: 'onboarding_complete',
    from: ['get_started'],
    to: 'get_ready',
    when: (f) => f.consentsComplete && f.preferencesMinimum,
  },
  {
    id: 'ready_to_tour',
    from: ['get_ready'],
    to: 'search_tour',
    when: (f) => f.buyerAgreementCompleted && (f.preApprovalProvided || !!f.preApprovalWaived),
  },
  {
    id: 'offer_started',
    from: ['search_tour'],
    to: 'make_offer',
    when: (f) => !!f.activeDeal && OFFER_ACTIVE.includes(f.activeDeal.status),
  },
  {
    id: 'offer_accepted',
    from: ['search_tour', 'make_offer'],
    to: 'under_contract',
    when: (f) => f.activeDeal?.status === 'accepted',
  },
  {
    id: 'contingencies_cleared',
    from: ['under_contract'],
    to: 'closing',
    when: (f) => f.activeDeal?.status === 'accepted' && f.activeDeal.contingenciesCleared,
  },
  {
    id: 'close_recorded',
    from: ['closing'],
    to: 'home',
    when: (f) => (f.activeDeal?.status === 'closed' || f.activeDeal?.status === 'accepted') && !!f.activeDeal?.closeRecorded,
  },
];

export function stageDef(template: JourneyTemplate, key: StageKey): StageDef {
  const s = template.stages.find((x) => x.key === key);
  if (!s) throw new Error(`Unknown stage ${key} in template ${template.id}`);
  return s;
}

export function stageOrder(template: JourneyTemplate, key: StageKey): number {
  return stageDef(template, key).order;
}

/** One evaluation step. Returns null when nothing should change. */
export function nextTransition(state: JourneyState, facts: JourneyFacts, template: JourneyTemplate): Transition | null {
  if (state.paused || state.stage === 'home') return null;
  for (const rule of RULES) {
    if (rule.from.includes(state.stage) && rule.when(facts)) {
      return {
        from: state.stage,
        to: rule.to,
        trigger: rule.id,
        backward: stageOrder(template, rule.to) < stageOrder(template, state.stage),
      };
    }
  }
  return null;
}

/**
 * Apply rules until the stage is stable (facts can satisfy several stages at once, e.g. a Buyer who
 * finished onboarding and signed the agreement in one sitting). Capped to the number of stages.
 * A backward move always stops the run so a lost deal is never immediately re-advanced.
 */
export function advance(state: JourneyState, facts: JourneyFacts, template: JourneyTemplate): Transition[] {
  const out: Transition[] = [];
  let current = state;
  for (let i = 0; i < template.stages.length; i++) {
    const t = nextTransition(current, facts, template);
    if (!t) break;
    out.push(t);
    current = { ...current, stage: t.to };
    if (t.backward) break;
  }
  return out;
}

/** Realtor manual move (any direction). Validates the target exists. */
export function manualMove(state: JourneyState, to: StageKey, template: JourneyTemplate): Transition | null {
  if (state.stage === to) return null;
  return {
    from: state.stage,
    to,
    trigger: 'MANUAL',
    backward: stageOrder(template, to) < stageOrder(template, state.stage),
  };
}

export type GateResult = { allowed: true } | { allowed: false; reason: 'STAGE_TOO_EARLY' | 'BUYER_AGREEMENT_REQUIRED'; message: string };

/** Stage-gated actions, e.g. the tour gate (functional spec FR-FEED-12). */
export function checkGate(gate: GateKey, state: JourneyState, facts: JourneyFacts, template: JourneyTemplate): GateResult {
  const g = template.gates[gate];
  if (stageOrder(template, state.stage) < stageOrder(template, g.minStage)) {
    return { allowed: false, reason: 'STAGE_TOO_EARLY', message: `Available from ${stageDef(template, g.minStage).label}.` };
  }
  if (g.requires.includes('buyerAgreementCompleted') && !facts.buyerAgreementCompleted) {
    return {
      allowed: false,
      reason: 'BUYER_AGREEMENT_REQUIRED',
      message: 'Sign your Buyer Agency Agreement to start booking tours.',
    };
  }
  return { allowed: true };
}

/** Plain-language line for the Buyer notification when a stage changes. */
export function describeTransition(t: Transition, template: JourneyTemplate): string {
  const to = stageDef(template, t.to);
  switch (t.trigger) {
    case 'deal_lost':
      return "This one didn't work out. Your Realtor is on it, and you're back to searching with everything you've learned.";
    case 'offer_accepted':
      return 'Your offer was accepted. You are under contract!';
    case 'close_recorded':
      return 'Welcome home! Every document stays saved for you.';
    case 'MANUAL':
      return `Your Realtor moved you to ${to.label}.`;
    default:
      return `Next step: ${to.label}. ${to.summary}`;
  }
}
