import { z } from 'zod';
import type { StageKey } from './journey/template';

export const ReadinessAction = z.enum(['record_agreement', 'record_preapproval', 'waive_preapproval']);
export type ReadinessAction = z.infer<typeof ReadinessAction>;

export interface HouseholdReadiness {
  householdId: string;
  displayName: string;
  stage: StageKey | null;
  buyerAgreement: { recordedAt: string } | null;
  preApproval: { status: 'provided' | 'waived'; recordedAt: string } | null;
  tourAllowed: boolean;
  canRecord: boolean;
  stageChangeReason: string | null;
}
