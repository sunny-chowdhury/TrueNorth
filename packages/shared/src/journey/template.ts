/**
 * Default journey stage template (functional spec §4B.1).
 * Document names use Arizona/ARMLS examples and must be confirmed with a practicing Realtor.
 */

export type StageKey =
  | 'get_started' | 'get_ready' | 'search_tour' | 'make_offer' | 'under_contract' | 'closing' | 'home';

export type TaskOwner = 'BUYER' | 'REALTOR' | 'LENDER' | 'TITLE';

export interface StageDoc {
  name: string;
  /** One plain-English line shown under the tracker. */
  explainer: string;
  /** Present when the document must be signed in True North. */
  docKind?: 'BUYER_AGREEMENT' | 'OTHER';
  /** Some documents only apply sometimes (e.g. lead-based paint for pre-1978 homes). */
  conditional?: string;
}

export interface StageTask {
  id: string;
  title: string;
  owner: TaskOwner;
  realtorOnly?: boolean;
}

export interface StageDef {
  key: StageKey;
  label: string;
  order: number;
  summary: string;
  youllSign: StageDoc[];
  youllProvide: StageDoc[];
  tasks: StageTask[];
}

export type GateKey = 'tour_request';

export interface JourneyTemplate {
  id: string;
  version: number;
  stages: StageDef[];
  gates: Record<GateKey, { minStage: StageKey; requires: Array<'buyerAgreementCompleted'> }>;
}

export const DEFAULT_TEMPLATE: JourneyTemplate = {
  id: 'default-az',
  version: 1,
  gates: {
    tour_request: { minStage: 'search_tour', requires: ['buyerAgreementCompleted'] },
  },
  stages: [
    {
      key: 'get_started', label: 'Get Started', order: 1,
      summary: 'Set up your account and tell us what you are looking for.',
      youllSign: [
        { name: 'E-sign disclosure', explainer: 'Lets you sign documents electronically.' },
        { name: 'Terms of use', explainer: 'How True North works and how your data is used.' },
      ],
      youllProvide: [],
      tasks: [
        { id: 'consents', title: 'Accept terms and e-sign disclosure', owner: 'BUYER' },
        { id: 'preferences', title: 'Tell us what you are looking for', owner: 'BUYER' },
      ],
    },
    {
      key: 'get_ready', label: 'Get Ready', order: 2,
      summary: 'Line up your financing and make it official with your Realtor.',
      youllSign: [
        {
          name: 'Buyer Agency Agreement', docKind: 'BUYER_AGREEMENT',
          explainer: 'Confirms your Realtor represents you and how they are paid. Needed before tours.',
        },
      ],
      youllProvide: [
        { name: 'Pre-approval letter (or proof of funds)', explainer: 'Shows sellers you can buy. Shared only if you choose.' },
        { name: 'Wire fraud advisory', explainer: 'How to spot fake wiring instructions. You will acknowledge it.' },
      ],
      tasks: [
        { id: 'buyer_agreement', title: 'Sign the Buyer Agency Agreement', owner: 'BUYER' },
        { id: 'pre_approval', title: 'Upload your pre-approval letter', owner: 'BUYER' },
        { id: 'lender_intro', title: 'Introduce a lender if needed', owner: 'REALTOR' },
      ],
    },
    {
      key: 'search_tour', label: 'Search & Tour', order: 3,
      summary: 'React to homes your Realtor sends and book tours.',
      youllSign: [],
      youllProvide: [],
      tasks: [
        { id: 'react', title: 'React to the homes in your feed', owner: 'BUYER' },
        { id: 'tours', title: 'Schedule tours', owner: 'REALTOR' },
      ],
    },
    {
      key: 'make_offer', label: 'Make an Offer', order: 4,
      summary: 'Your Realtor drafts and negotiates an offer with you.',
      youllSign: [
        { name: 'Purchase contract', explainer: 'Your offer to buy the home.', docKind: 'OTHER' },
        { name: 'Counteroffers and addenda', explainer: 'Any changes agreed during negotiation.', docKind: 'OTHER' },
        { name: 'Lead-based paint disclosure', explainer: 'Required for homes built before 1978.', docKind: 'OTHER', conditional: 'yearBuilt < 1978' },
      ],
      youllProvide: [{ name: 'Earnest money receipt', explainer: 'Proof your deposit was sent to escrow.' }],
      tasks: [
        { id: 'draft_offer', title: 'Draft the offer', owner: 'REALTOR' },
        { id: 'sign_offer', title: 'Sign the purchase contract', owner: 'BUYER' },
      ],
    },
    {
      key: 'under_contract', label: 'Under Contract', order: 5,
      summary: 'Inspection, appraisal, financing and title, each with a deadline.',
      youllSign: [
        { name: 'Seller disclosure acknowledgment', explainer: 'Confirms you received the seller\'s disclosures.', docKind: 'OTHER' },
        { name: 'Inspection notice and repair request', explainer: 'Your requests after the inspection (AZ: BINSR).', docKind: 'OTHER' },
        { name: 'HOA document acknowledgment', explainer: 'Confirms you received HOA rules and fees.', docKind: 'OTHER', conditional: 'hasHoa' },
      ],
      youllProvide: [
        { name: 'Inspection report', explainer: 'From your inspector.' },
        { name: 'Appraisal', explainer: 'From your lender.' },
        { name: 'Loan approval', explainer: 'From your lender.' },
      ],
      tasks: [
        { id: 'inspection', title: 'Complete the inspection', owner: 'BUYER' },
        { id: 'appraisal', title: 'Appraisal', owner: 'LENDER' },
        { id: 'loan_approval', title: 'Final loan approval', owner: 'LENDER' },
        { id: 'title', title: 'Title commitment', owner: 'TITLE' },
      ],
    },
    {
      key: 'closing', label: 'Closing', order: 6,
      summary: 'Final walkthrough and signing at title. True North tracks it for you.',
      youllSign: [],
      youllProvide: [{ name: 'Closing disclosure reviewed', explainer: 'Your lender sends it at least 3 days before closing.' }],
      tasks: [
        { id: 'walkthrough', title: 'Final walkthrough', owner: 'BUYER' },
        { id: 'sign_at_title', title: 'Sign at title/escrow', owner: 'TITLE' },
        { id: 'recording', title: 'Confirm recording', owner: 'REALTOR' },
      ],
    },
    {
      key: 'home', label: 'Home!', order: 7,
      summary: 'Keys in hand. Every document stays saved for you.',
      youllSign: [], youllProvide: [], tasks: [],
    },
  ],
};
