import { GetCommand, QueryCommand, type QueryCommandInput, type DynamoDBDocumentClient, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { keys, type Key } from '@turnnorth/shared';
import { NotFoundError } from '../utils/errors';

export type HouseholdAccessCheck = NonNullable<TransactWriteCommandInput['TransactItems']>[number];
export interface HouseholdProfile {
  displayName?: string;
  onboardingStep?: string;
}
export interface PrimaryPairing {
  realtorId: string;
  firmId: string;
  pairingId: string;
  userId: string;
}

export function createHouseholdAccess({ tableName, client }: { tableName: string; client: DynamoDBDocumentClient }) {
  async function get<T>(key: Key): Promise<T | undefined> {
    const { Item } = await client.send(new GetCommand({ TableName: tableName, Key: key, ConsistentRead: true }));
    return Item as T | undefined;
  }

  async function queryByPrefix<T>(partition: string, prefix: string, index = false) {
    const items: T[] = [];
    let cursor: QueryCommandInput['ExclusiveStartKey'];
    do {
      const result = await client.send(new QueryCommand({
        TableName: tableName,
        IndexName: index ? 'GSI1' : undefined,
        ConsistentRead: !index,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        ExpressionAttributeNames: { '#pk': index ? 'GSI1PK' : 'PK', '#sk': index ? 'GSI1SK' : 'SK' },
        ExpressionAttributeValues: { ':pk': partition, ':prefix': prefix },
        ExclusiveStartKey: cursor,
      }));
      items.push(...(result.Items as T[] ?? []));
      cursor = result.LastEvaluatedKey;
    } while (cursor);
    return items;
  }

  async function primaryPairing(householdId: string): Promise<PrimaryPairing | undefined> {
    const state = await get<{ firmId?: string; primaryRealtorId?: string }>(keys.pairingState(householdId));
    if (!state?.firmId || !state.primaryRealtorId) return undefined;
    const { primaryRealtorId: realtorId, firmId } = state;
    const [realtor, lock] = await Promise.all([
      get<{ userId: string; firmId: string }>(keys.realtor(realtorId)),
      get<{ pairingId: string }>(keys.activeLock(householdId, realtorId)),
    ]);
    if (!realtor?.userId || realtor.firmId !== firmId || !lock?.pairingId) return undefined;
    const { pairingId } = lock;
    const pairing = await get<{ status: string; firmId: string; role: string }>(keys.pairing(householdId, realtorId, pairingId));
    if (pairing?.status !== 'active' || pairing.firmId !== firmId || pairing.role !== 'PRIMARY') return undefined;
    return { realtorId, firmId, pairingId, userId: realtor.userId };
  }

  async function requireBuyer(userId: string, householdId: string): Promise<HouseholdProfile> {
    const [profile, member] = await Promise.all([
      get<HouseholdProfile>(keys.household(householdId)),
      get<{ userId: string }>(keys.member(householdId, userId)),
    ]);
    if (!profile || profile.onboardingStep === 'pending' || member?.userId !== userId) throw new NotFoundError('Household');
    return profile;
  }

  async function requireRealtor(userId: string, householdId: string, { includePending = false } = {}): Promise<{ profile: HouseholdProfile; pairing: PrimaryPairing }> {
    const [profile, pairing] = await Promise.all([get<HouseholdProfile>(keys.household(householdId)), primaryPairing(householdId)]);
    if (!profile || (!includePending && profile.onboardingStep === 'pending') || pairing?.userId !== userId) throw new NotFoundError('Household');
    return { profile, pairing };
  }

  function activeHouseholdCheck(householdId: string): HouseholdAccessCheck {
    return { ConditionCheck: {
      TableName: tableName, Key: keys.household(householdId),
      ConditionExpression: 'attribute_exists(PK) AND (attribute_not_exists(onboardingStep) OR onboardingStep <> :pending)',
      ExpressionAttributeValues: { ':pending': 'pending' },
    } };
  }

  function memberCheck(userId: string, householdId: string): HouseholdAccessCheck {
    return { ConditionCheck: {
      TableName: tableName, Key: keys.member(householdId, userId),
      ConditionExpression: 'userId = :user', ExpressionAttributeValues: { ':user': userId },
    } };
  }

  function primaryPairingChecks(householdId: string, { realtorId, firmId, pairingId, userId }: PrimaryPairing): HouseholdAccessCheck[] {
    return [
      { ConditionCheck: { TableName: tableName, Key: keys.pairingState(householdId),
        ConditionExpression: 'primaryRealtorId = :realtor AND firmId = :firm',
        ExpressionAttributeValues: { ':realtor': realtorId, ':firm': firmId },
      } },
      { ConditionCheck: { TableName: tableName, Key: keys.activeLock(householdId, realtorId),
        ConditionExpression: 'pairingId = :pairing', ExpressionAttributeValues: { ':pairing': pairingId },
      } },
      { ConditionCheck: { TableName: tableName, Key: keys.realtor(realtorId),
        ConditionExpression: 'userId = :user AND firmId = :firm',
        ExpressionAttributeValues: { ':user': userId, ':firm': firmId },
      } },
      { ConditionCheck: { TableName: tableName, Key: keys.pairing(householdId, realtorId, pairingId),
        ConditionExpression: '#status = :active AND #role = :primary AND firmId = :firm',
        ExpressionAttributeNames: { '#status': 'status', '#role': 'role' },
        ExpressionAttributeValues: { ':active': 'active', ':primary': 'PRIMARY', ':firm': firmId },
      } },
    ];
  }

  return { get, queryByPrefix, requireBuyer, primaryPairing, requireRealtor, activeHouseholdCheck, memberCheck, primaryPairingChecks };
}
