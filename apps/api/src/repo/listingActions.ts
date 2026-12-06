import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand, TransactWriteCommand, type QueryCommandInput } from '@aws-sdk/lib-dynamodb';
import {
  checkGate, DEFAULT_TEMPLATE, keys, listingReactions, prefixes, ZillowFeedEntrySchema,
  type BuyerListingActionState, type Key, type ListingReaction, type StageKey, type TourGate, type TourRequest, type TourResponseStatus,
} from '@truenorth/shared';
import { AppError, ConflictError, NotFoundError } from '../utils/errors';
import { createHouseholdAccess, type HouseholdAccessCheck, type PrimaryPairing } from './householdAccess';

interface TourRecord extends TourRequest {
  buyerUserId: string;
  realtorId: string;
  pairingId: string;
}

interface TourJourney {
  stage: StageKey;
  paused?: boolean;
  readiness?: { buyerAgreement?: { recordedAt: string; recordedBy: string } };
}

interface TourInput { requestedTime?: string }
interface TourResponseInput { status: TourResponseStatus; response: string }

const unavailableGate = { allowed: false, reason: 'TOURS_UNAVAILABLE', message: 'Tour requests are unavailable right now. Message your Realtor for help.' } as const;
const stages = DEFAULT_TEMPLATE.stages.map(({ key }) => key);
const minimumStage = DEFAULT_TEMPLATE.gates.tour_request.minStage;
const allowedTourStages = stages.slice(stages.indexOf(minimumStage));
const stageValues = Object.fromEntries(allowedTourStages.map((stage, index) => [`:stage${index}`, stage]));
const stageCondition = `#stage IN (${Object.keys(stageValues).join(', ')})`;
const isWriteConflict = (error: unknown) => error instanceof Error && (
  error.name === 'TransactionConflictException' || error.name === 'TransactionCanceledException'
);

function tourDto(record: TourRecord): TourRequest {
  const { householdId, listingId, buyerName, listing, status, requestedAt, requestedTime, response, respondedAt } = record;
  return { householdId, listingId, buyerName, listing, status, requestedAt, requestedTime, response, respondedAt };
}

export function createDynamoListingActionsRepo({ tableName, client, now = () => new Date() }: {
  tableName: string;
  client?: DynamoDBDocumentClient;
  now?: () => Date;
}) {
  const db = client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  const access = createHouseholdAccess({ tableName, client: db });

  async function queryByPrefix<T>(partition: string, prefix: string, index = false) {
    const items: T[] = [];
    let next: QueryCommandInput['ExclusiveStartKey'];
    do {
      const result = await db.send(new QueryCommand({
        TableName: tableName,
        IndexName: index ? 'GSI1' : undefined,
        ConsistentRead: !index,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        ExpressionAttributeNames: { '#pk': index ? 'GSI1PK' : 'PK', '#sk': index ? 'GSI1SK' : 'SK' },
        ExpressionAttributeValues: { ':pk': partition, ':prefix': prefix },
        ExclusiveStartKey: next,
      }));
      items.push(...(result.Items as T[] ?? []));
      next = result.LastEvaluatedKey;
    } while (next);
    return items;
  }

  async function getTourGate(householdId: string): Promise<TourGate> {
    const journey = await access.get<TourJourney>(keys.journey(householdId));
    if (!journey || journey.paused || !stages.includes(journey.stage)) return unavailableGate;
    const agreement = journey.readiness?.buyerAgreement;
    return checkGate('tour_request', journey, {
      buyerAgreementCompleted: Boolean(agreement?.recordedAt && agreement.recordedBy),
      consentsComplete: true,
      preferencesMinimum: true,
      preApprovalProvided: false,
    }, DEFAULT_TEMPLATE);
  }

  function assertTourGate(gate: TourGate): asserts gate is { allowed: true } {
    if (!gate.allowed) throw new AppError(gate.message, 409, gate.reason);
  }

  async function sentListing(householdId: string, listingId: string) {
    const row = await access.get<{ status: string; snapshot?: { kind: string } }>(keys.feedItem(householdId, listingId));
    const listing = ZillowFeedEntrySchema.safeParse(row?.snapshot);
    if (row?.status !== 'sent' || row.snapshot?.kind !== 'zillow' || !listing.success
      || listing.data.householdId !== householdId || listing.data.listingId !== listingId) throw new NotFoundError('Listing');
    return listing.data;
  }

  function buyerListingChecks(userId: string, householdId: string, listingId: string): HouseholdAccessCheck[] {
    return [
      access.activeHouseholdCheck(householdId),
      access.memberCheck(userId, householdId),
      { ConditionCheck: {
        TableName: tableName, Key: keys.feedItem(householdId, listingId),
        ConditionExpression: '#status = :sent AND #snapshot.#kind = :zillow AND #snapshot.#household = :household AND #snapshot.#listing = :listing',
        ExpressionAttributeNames: { '#status': 'status', '#snapshot': 'snapshot', '#kind': 'kind', '#household': 'householdId', '#listing': 'listingId' },
        ExpressionAttributeValues: { ':sent': 'sent', ':zillow': 'zillow', ':household': householdId, ':listing': listingId },
      } },
    ];
  }

  function journeyCheck(householdId: string): HouseholdAccessCheck {
    return { ConditionCheck: {
      TableName: tableName, Key: keys.journey(householdId),
      ConditionExpression: `${stageCondition} AND attribute_exists(#readiness.#agreement) AND (attribute_not_exists(#paused) OR #paused = :unpaused)`,
      ExpressionAttributeNames: { '#stage': 'stage', '#readiness': 'readiness', '#agreement': 'buyerAgreement', '#paused': 'paused' },
      ExpressionAttributeValues: { ...stageValues, ':unpaused': false },
    } };
  }

  function tourBelongsTo(tour: TourRecord, pairing: PrimaryPairing) {
    return tour.realtorId === pairing.realtorId && tour.pairingId === pairing.pairingId;
  }

  async function buyerTourAccess(userId: string, householdId: string, listingId: string) {
    const profile = await access.requireBuyer(userId, householdId);
    const [listing, pairing, gate] = await Promise.all([
      sentListing(householdId, listingId), access.primaryPairing(householdId), getTourGate(householdId),
    ]);
    if (!pairing) throw new AppError(unavailableGate.message, 409, unavailableGate.reason);
    return { profile, listing, pairing, gate };
  }

  async function getBuyerActions(userId: string, householdId: string): Promise<BuyerListingActionState> {
    await access.requireBuyer(userId, householdId);
    const { PK } = keys.household(householdId);
    const [gate, pairing, reactions, tours] = await Promise.all([
      getTourGate(householdId),
      access.primaryPairing(householdId),
      queryByPrefix<{ SK: string; userId: string; listingId: string; reaction: ListingReaction }>(PK, prefixes.reactions),
      queryByPrefix<TourRecord & Key>(PK, prefixes.tours),
    ]);
    return {
      gate: pairing ? gate : unavailableGate,
      reactions: Object.fromEntries(reactions.filter(({ SK, userId: actor, listingId, reaction }) => actor === userId
        && keys.reaction(householdId, listingId, userId).SK === SK && listingReactions.includes(reaction))
        .map(({ listingId, reaction }) => [listingId, reaction])),
      tours: Object.fromEntries(tours.filter((tour) => tour.householdId === householdId
        && keys.tourRequest(householdId, tour.listingId).SK === tour.SK)
        .map((tour) => [tour.listingId, tourDto(tour)])),
    };
  }

  async function setReaction(userId: string, householdId: string, listingId: string, reaction: ListingReaction | null) {
    await access.requireBuyer(userId, householdId);
    await sentListing(householdId, listingId);
    const key = keys.reaction(householdId, listingId, userId);
    const write: HouseholdAccessCheck = reaction === null
      ? { Delete: { TableName: tableName, Key: key } }
      : { Put: { TableName: tableName, Item: { ...key, userId, listingId, reaction, updatedAt: now().toISOString() } } };
    try {
      await db.send(new TransactWriteCommand({ TransactItems: [...buyerListingChecks(userId, householdId, listingId), write] }));
    } catch (error) {
      if (!isWriteConflict(error)) throw error;
      await access.requireBuyer(userId, householdId);
      await sentListing(householdId, listingId);
      throw new ConflictError('The listing changed. Try reacting again.');
    }
    return reaction;
  }

  async function requestTour(userId: string, householdId: string, listingId: string, { requestedTime }: TourInput) {
    const { profile, listing, pairing, gate } = await buyerTourAccess(userId, householdId, listingId);
    const key = keys.tourRequest(householdId, listingId);
    const existing = await access.get<TourRecord>(key);
    if (existing) return tourDto(existing);
    assertTourGate(gate);
    const record: TourRecord = {
      householdId, listingId, buyerName: profile.displayName || 'Buyer household', listing, status: 'requested',
      requestedAt: now().toISOString(), ...(requestedTime && { requestedTime }),
      buyerUserId: userId, realtorId: pairing.realtorId, pairingId: pairing.pairingId,
    };
    try {
      await db.send(new TransactWriteCommand({ TransactItems: [
        ...buyerListingChecks(userId, householdId, listingId),
        ...access.primaryPairingChecks(householdId, pairing),
        journeyCheck(householdId),
        { Put: { TableName: tableName,
          Item: { ...key, ...keys.tourByRealtor(pairing.realtorId, record.requestedAt, householdId, listingId), ...record },
          ConditionExpression: 'attribute_not_exists(PK)',
        } },
      ] }));
      return tourDto(record);
    } catch (error) {
      if (!isWriteConflict(error)) throw error;
      const current = await buyerTourAccess(userId, householdId, listingId);
      const saved = await access.get<TourRecord>(key);
      if (saved) return tourDto(saved);
      assertTourGate(current.gate);
      throw new ConflictError('The listing or Realtor pairing changed. Try requesting the tour again.');
    }
  }

  async function listRealtorTours(userId: string): Promise<TourRequest[]> {
    const profiles = await queryByPrefix<{ PK: string; GSI1SK: string; userId: string }>(keys.realtorByUser(userId, '').GSI1PK, prefixes.realtors, true);
    const requests = await Promise.all(profiles.filter((profile) => profile.userId === userId && profile.GSI1SK === profile.PK)
      .map((profile) => queryByPrefix<TourRecord & Key>(profile.PK, prefixes.tours, true)));
    const householdIds = [...new Set(requests.flat().map(({ householdId }) => householdId))];
    const pairings = new Map(await Promise.all(householdIds.map(async (householdId) => {
      const active = await access.requireRealtor(userId, householdId).catch((error: unknown) => {
        if (!(error instanceof NotFoundError)) throw error;
      });
      return [householdId, active?.pairing] as const;
    })));
    const records = await Promise.all(requests.flat().map(async ({ householdId, listingId }) => {
      const pairing = pairings.get(householdId);
      if (!pairing) return undefined;
      const stored = await access.get<TourRecord>(keys.tourRequest(householdId, listingId));
      return stored && tourBelongsTo(stored, pairing) ? stored : undefined;
    }));
    return records.filter((record): record is TourRecord => Boolean(record)).map(tourDto)
      .sort((left, right) => Number(right.status === 'requested') - Number(left.status === 'requested')
        || right.requestedAt.localeCompare(left.requestedAt));
  }

  async function respondToTour(userId: string, householdId: string, listingId: string, input: TourResponseInput) {
    const { pairing } = await access.requireRealtor(userId, householdId);
    const key = keys.tourRequest(householdId, listingId);
    const existing = await access.get<TourRecord>(key);
    if (!existing || !tourBelongsTo(existing, pairing)) throw new NotFoundError('Tour request');
    function previousResponse(tour: TourRecord) {
      if (tour.status === input.status && tour.response === input.response) return tourDto(tour);
      throw new ConflictError('This tour request already has a response.');
    }
    if (existing.status !== 'requested') return previousResponse(existing);
    const respondedAt = now().toISOString();
    try {
      await db.send(new TransactWriteCommand({ TransactItems: [
        access.activeHouseholdCheck(householdId),
        ...access.primaryPairingChecks(householdId, pairing),
        { Update: {
          TableName: tableName, Key: key,
          ConditionExpression: '#status = :requested AND realtorId = :realtor AND pairingId = :pairing',
          UpdateExpression: 'SET #status = :status, #response = :response, respondedAt = :respondedAt, respondedBy = :respondedBy',
          ExpressionAttributeNames: { '#status': 'status', '#response': 'response' },
          ExpressionAttributeValues: { ':requested': 'requested', ':realtor': pairing.realtorId, ':pairing': pairing.pairingId,
            ':status': input.status, ':response': input.response, ':respondedAt': respondedAt, ':respondedBy': userId },
        } },
      ] }));
      return tourDto({ ...existing, ...input, respondedAt });
    } catch (error) {
      if (!isWriteConflict(error)) throw error;
      const current = await access.requireRealtor(userId, householdId);
      const saved = await access.get<TourRecord>(key);
      if (!saved || !tourBelongsTo(saved, current.pairing)) throw new NotFoundError('Tour request');
      if (saved.status !== 'requested') return previousResponse(saved);
      throw new ConflictError('The tour changed. Try responding again.');
    }
  }

  return { getBuyerActions, setReaction, requestTour, listRealtorTours, respondToTour };
}

export type ListingActionsRepo = ReturnType<typeof createDynamoListingActionsRepo>;
