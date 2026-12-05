import { DynamoDBClient, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, type QueryCommandOutput, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { keys, prefixes, sha256Hex, ZillowCapture, ZillowFeedEntry, ZillowFeedEntrySchema } from '@truenorth/shared';
import { ConflictError, NotFoundError } from '../utils/errors';

export interface ListingBuyer {
  householdId: string;
  displayName: string;
}

export interface ZillowFeedRepo {
  listCaptureBuyers(userId: string): Promise<ListingBuyer[]>;
  sendListing(userId: string, capture: ZillowCapture): Promise<{ item: ZillowFeedEntry; alreadySent: boolean }>;
  getBuyerFeed(userId: string): Promise<ZillowFeedEntry[]>;
}

interface Realtor {
  realtorId: string;
  firmId: string;
}

interface ActivePairing extends Realtor {
  pairingId: string;
}

const stringId = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

export function createDynamoZillowFeedRepo(options: { tableName: string; client?: DynamoDBDocumentClient }): ZillowFeedRepo {
  const { tableName } = options;
  const doc = options.client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });

  async function read(key: { PK: string; SK: string }) {
    const result = await doc.send(new GetCommand({ TableName: tableName, Key: key, ConsistentRead: true }));
    return result.Item;
  }

  async function byOwner(partition: string, prefix: string) {
    const results: { GSI1SK?: unknown }[] = [];
    let cursor;
    do {
      const page: QueryCommandOutput = await doc.send(new QueryCommand({
        TableName: tableName,
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :partition AND begins_with(GSI1SK, :prefix)',
        ExpressionAttributeValues: { ':partition': partition, ':prefix': prefix },
        ProjectionExpression: 'GSI1SK',
        ExclusiveStartKey: cursor,
      }));
      results.push(...(page.Items ?? []));
      cursor = page.LastEvaluatedKey;
    } while (cursor);
    return results.map((row) => row.GSI1SK).filter(stringId);
  }

  async function getRealtors(userId: string): Promise<Realtor[]> {
    const indexed = await byOwner(keys.realtorByUser(userId, '').GSI1PK, prefixes.realtors);
    const realtors = await Promise.all(indexed.map(async (sortKey) => {
      const realtorId = sortKey.slice(prefixes.realtors.length);
      const realtor = await read(keys.realtor(realtorId));
      return realtor?.userId === userId && stringId(realtor.firmId) ? { realtorId, firmId: realtor.firmId } : undefined;
    }));
    return realtors.filter((realtor) => realtor !== undefined);
  }

  async function activePairing(householdId: string, realtor: Realtor): Promise<ActivePairing | undefined> {
    const lock = await read(keys.activeLock(householdId, realtor.realtorId));
    if (!stringId(lock?.pairingId)) return undefined;
    const pairing = await read(keys.pairing(householdId, realtor.realtorId, lock.pairingId));
    if (pairing?.status !== 'active' || pairing.firmId !== realtor.firmId || pairing.permissions?.canPinListings !== true) return undefined;
    return { ...realtor, pairingId: lock.pairingId };
  }

  async function findPairing(householdId: string, userId: string) {
    for (const realtor of await getRealtors(userId)) {
      const pairing = await activePairing(householdId, realtor);
      if (pairing) return pairing;
    }
  }

  async function accessibleHousehold(householdId: string) {
    const profile = await read(keys.household(householdId));
    return profile?.onboardingStep === 'pending' ? undefined : profile;
  }

  async function listCaptureBuyers(userId: string) {
    const buyers = new Map<string, ListingBuyer>();
    for (const realtor of await getRealtors(userId)) {
      const indexed = await byOwner(keys.pairingByRealtor(realtor.realtorId, '', '').GSI1PK, prefixes.households);
      const householdIds = new Set(indexed.map((value) => value.slice(prefixes.households.length).split('#')[0]).filter(stringId));
      for (const householdId of householdIds) {
        if (buyers.has(householdId) || !await activePairing(householdId, realtor)) continue;
        const profile = await accessibleHousehold(householdId);
        if (stringId(profile?.displayName)) buyers.set(householdId, { householdId, displayName: profile.displayName });
      }
    }
    return [...buyers.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async function sendListing(userId: string, capture: ZillowCapture) {
    const { householdId, propertyId } = capture;
    const pairing = await findPairing(householdId, userId);
    if (!pairing || !await accessibleHousehold(householdId)) throw new NotFoundError('Buyer');
    // Zillow-only prototype records have no normalized address yet. Scope the identifier to the source.
    const listingId = sha256Hex(`zillow:${propertyId}`);
    const sentAt = new Date().toISOString();
    const entry = ZillowFeedEntrySchema.parse({ ...capture, listingId, sentAt });
    const feedKey = keys.feedItem(householdId, listingId);
    try {
      await doc.send(new TransactWriteCommand({ TransactItems: [
        { ConditionCheck: {
          TableName: tableName,
          Key: keys.household(householdId),
          ConditionExpression: 'attribute_exists(PK) AND (attribute_not_exists(onboardingStep) OR onboardingStep <> :pending)',
          ExpressionAttributeValues: { ':pending': 'pending' },
        } },
        { ConditionCheck: {
          TableName: tableName,
          Key: keys.realtor(pairing.realtorId),
          ConditionExpression: 'userId = :user AND firmId = :firm',
          ExpressionAttributeValues: { ':user': userId, ':firm': pairing.firmId },
        } },
        { ConditionCheck: {
          TableName: tableName,
          Key: keys.activeLock(householdId, pairing.realtorId),
          ConditionExpression: 'pairingId = :id',
          ExpressionAttributeValues: { ':id': pairing.pairingId },
        } },
        { ConditionCheck: {
          TableName: tableName,
          Key: keys.pairing(householdId, pairing.realtorId, pairing.pairingId),
          ConditionExpression: '#status = :active AND firmId = :firm AND #permissions.#canPinListings = :allowed',
          ExpressionAttributeNames: { '#status': 'status', '#permissions': 'permissions', '#canPinListings': 'canPinListings' },
          ExpressionAttributeValues: { ':active': 'active', ':firm': pairing.firmId, ':allowed': true },
        } },
        { Put: {
          TableName: tableName,
          Item: { ...feedKey, ...keys.feedItemSent(householdId, sentAt), sentBy: userId, status: 'sent', snapshot: { kind: 'zillow', ...entry } },
          ConditionExpression: 'attribute_not_exists(PK)',
        } },
      ] }));
      return { item: entry, alreadySent: false };
    } catch (error) {
      if (!(error instanceof TransactionCanceledException) || !error.CancellationReasons?.some(({ Code }) => Code === 'ConditionalCheckFailed')) throw error;
      if (!await findPairing(householdId, userId) || !await accessibleHousehold(householdId)) throw new NotFoundError('Buyer');
      const existing = await read(feedKey);
      const snapshot = ZillowFeedEntrySchema.safeParse(existing?.snapshot);
      if (existing?.status === 'sent' && existing.snapshot?.kind === 'zillow' && snapshot.success) {
        return { item: snapshot.data, alreadySent: true };
      }
      throw new ConflictError('This listing is already in this Buyer’s feed');
    }
  }

  async function getBuyerFeed(userId: string) {
    const memberships = await byOwner(keys.memberByUser(userId, '').GSI1PK, prefixes.households);
    const householdIds = new Set(memberships.map((value) => value.slice(prefixes.households.length)).filter(stringId));
    const batches = await Promise.all([...householdIds].map(async (householdId) => {
      const membership = await read(keys.member(householdId, userId));
      if (membership?.userId !== userId || !await accessibleHousehold(householdId)) return [];
      const listings = await doc.send(new QueryCommand({
        TableName: tableName,
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :sent',
        ExpressionAttributeValues: { ':sent': keys.feedItemSent(householdId, '').GSI2PK },
        ScanIndexForward: false,
        Limit: 50,
      }));
      return (listings.Items ?? []).flatMap((row) => {
        if (row.status !== 'sent' || row.snapshot?.kind !== 'zillow') return [];
        const snapshot = ZillowFeedEntrySchema.safeParse(row.snapshot);
        return snapshot.success && snapshot.data.householdId === householdId ? [snapshot.data] : [];
      });
    }));
    return batches.flat().sort((a, b) => b.sentAt.localeCompare(a.sentAt)).slice(0, 50);
  }

  return { listCaptureBuyers, sendListing, getBuyerFeed };
}
