import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, TransactWriteCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import {
  checkGate, DEFAULT_TEMPLATE, keys, nextTransition, stageOrder,
  type HouseholdReadiness, type JourneyFacts, type ReadinessAction, type StageKey,
} from '@turnnorth/shared';
import { ConflictError } from '../utils/errors';
import { createHouseholdAccess } from './householdAccess';

interface Recorded {
  recordedAt: string;
  recordedBy: string;
}

interface ReadinessRecords {
  buyerAgreement?: Recorded;
  preApproval?: Recorded & { status: 'provided' | 'waived' };
}

interface JourneyRecord {
  stage: StageKey;
  enteredAt?: string;
  paused?: boolean;
  readiness?: ReadinessRecords;
  readinessVersion?: number;
  lastTransitionTrigger?: string;
}

function journeyFacts(records: ReadinessRecords): JourneyFacts {
  return {
    consentsComplete: true,
    preferencesMinimum: true,
    buyerAgreementCompleted: Boolean(records.buyerAgreement),
    preApprovalProvided: records.preApproval?.status === 'provided',
    preApprovalWaived: records.preApproval?.status === 'waived',
  };
}

function recordAction(records: ReadinessRecords, action: ReadinessAction, recorded: Recorded): ReadinessRecords {
  switch (action) {
    case 'record_agreement':
      return records.buyerAgreement ? records : { ...records, buyerAgreement: recorded };
    case 'record_preapproval':
      return records.preApproval?.status === 'provided' ? records : {
        ...records, preApproval: { ...recorded, status: 'provided' },
      };
    case 'waive_preapproval':
      return records.preApproval ? records : { ...records, preApproval: { ...recorded, status: 'waived' } };
  }
}

function canRecord(journey?: JourneyRecord) {
  return Boolean(journey && journey.stage !== 'get_started' && !journey.paused
    && DEFAULT_TEMPLATE.stages.some(({ key }) => key === journey.stage));
}

function publicReadiness(householdId: string, name: string | undefined, journey: JourneyRecord | undefined, paired: boolean): HouseholdReadiness {
  const { buyerAgreement, preApproval } = journey?.readiness ?? {};
  return {
    householdId, displayName: name || 'Buyer household', stage: journey?.stage ?? null,
    buyerAgreement: buyerAgreement ? { recordedAt: buyerAgreement.recordedAt } : null,
    preApproval: preApproval ? { status: preApproval.status, recordedAt: preApproval.recordedAt } : null,
    tourAllowed: Boolean(paired && journey && !journey.paused
      && DEFAULT_TEMPLATE.stages.some(({ key }) => key === journey.stage)
      && checkGate('tour_request', journey, journeyFacts(journey.readiness ?? {}), DEFAULT_TEMPLATE).allowed),
    canRecord: paired && canRecord(journey),
    stageChangeReason: journey?.lastTransitionTrigger === 'ready_to_tour'
      ? 'You moved to Search & Tour when your Realtor confirmed your agreement and marked pre-approval as received or waived.' : null,
  };
}

function transactionChanged(error: unknown) {
  if (!(error instanceof Error)) return false;
  if (error.name === 'TransactionConflictException') return true;
  if (error.name !== 'TransactionCanceledException') return false;
  const reasons = (error as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
  return !reasons || reasons.some(({ Code }) => Code === 'ConditionalCheckFailed' || Code === 'TransactionConflict');
}

export function createDynamoHouseholdReadinessRepo({ tableName, client, now = () => new Date() }: {
  tableName: string; client?: DynamoDBDocumentClient; now?: () => Date;
}) {
  const db = client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  const access = createHouseholdAccess({ tableName, client: db });
  const readJourney = (householdId: string) => access.get<JourneyRecord>(keys.journey(householdId));

  return {
    async getBuyer(userId: string, householdId: string) {
      const profile = await access.requireBuyer(userId, householdId);
      const [journey, pairing] = await Promise.all([readJourney(householdId), access.primaryPairing(householdId)]);
      return { ...publicReadiness(householdId, profile.displayName, journey, Boolean(pairing)), canRecord: false };
    },
    async getRealtor(userId: string, householdId: string) {
      const { profile } = await access.requireRealtor(userId, householdId);
      return publicReadiness(householdId, profile.displayName, await readJourney(householdId), true);
    },
    async record(userId: string, householdId: string, action: ReadinessAction) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const { profile, pairing } = await access.requireRealtor(userId, householdId);
        const journey = await readJourney(householdId);
        if (!journey || !canRecord(journey)) throw new ConflictError('This checklist is unavailable until the buyer finishes setup and the journey is active.');

        // A transition must have a stage-event key later than the last transition, even on a same-millisecond retry.
        const lastEntry = journey.enteredAt ? Date.parse(journey.enteredAt) : NaN;
        const timestamp = new Date(Math.max(now().getTime(), Number.isFinite(lastEntry) ? lastEntry + 1 : 0)).toISOString();
        const previous = journey.readiness ?? {};
        const readiness = recordAction(previous, action, { recordedAt: timestamp, recordedBy: userId });
        const transition = nextTransition(journey, journeyFacts(readiness), DEFAULT_TEMPLATE);
        if (readiness === previous && !transition) return publicReadiness(householdId, profile.displayName, journey, true);

        const nextVersion = (journey.readinessVersion ?? 0) + 1;
        const updates = ['readiness = :readiness', 'readinessVersion = :nextVersion'];
        const names = { '#stage': 'stage' };
        const values: Record<string, unknown> = { ':readiness': readiness, ':nextVersion': nextVersion, ':currentStage': journey.stage, ':false': false };
        const versionCondition = journey.readinessVersion === undefined ? 'attribute_not_exists(readinessVersion)' : 'readinessVersion = :version';
        if (journey.readinessVersion !== undefined) values[':version'] = journey.readinessVersion;
        const nextJourney: JourneyRecord = { ...journey, readiness, readinessVersion: nextVersion };
        const changes: NonNullable<TransactWriteCommandInput['TransactItems']> = [];

        if (transition) {
          const index = keys.journeyByRealtor(pairing.realtorId, stageOrder(DEFAULT_TEMPLATE, transition.to), timestamp, householdId);
          Object.assign(values, { ':stage': transition.to, ':now': timestamp, ':gsiPartition': index.GSI2PK, ':gsiSort': index.GSI2SK, ':trigger': transition.trigger });
          updates.push('#stage = :stage', 'enteredAt = :now', 'GSI2PK = :gsiPartition', 'GSI2SK = :gsiSort', 'lastTransitionTrigger = :trigger');
          changes.push({ Put: {
            TableName: tableName, ConditionExpression: 'attribute_not_exists(PK)',
            Item: { ...keys.stageEvent(householdId, timestamp), type: 'journey.advanced', previousStage: transition.from,
              stage: transition.to, trigger: transition.trigger, actorId: userId, occurredAt: timestamp,
              readiness: { buyerAgreement: readiness.buyerAgreement, preApproval: readiness.preApproval } },
          } });
          Object.assign(nextJourney, { stage: transition.to, enteredAt: timestamp, lastTransitionTrigger: transition.trigger });
        }

        try {
          await db.send(new TransactWriteCommand({ TransactItems: [
            access.activeHouseholdCheck(householdId),
            ...access.primaryPairingChecks(householdId, pairing),
            { Update: {
              TableName: tableName, Key: keys.journey(householdId),
              UpdateExpression: 'SET ' + updates.join(', '),
              ConditionExpression: `#stage = :currentStage AND ${versionCondition} AND (attribute_not_exists(paused) OR paused = :false)`,
              ExpressionAttributeNames: names, ExpressionAttributeValues: values,
            } },
            ...changes,
          ] }));
          return publicReadiness(householdId, profile.displayName, nextJourney, true);
        } catch (error) {
          if (!transactionChanged(error)) throw error;
        }
      }
      throw new ConflictError('The checklist changed. Refresh it and try again.');
    },
  };
}

export type HouseholdReadinessRepo = ReturnType<typeof createDynamoHouseholdReadinessRepo>;
