import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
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
interface TourResponseInput { status: TourResponseStatus; response: string; scheduledAt?: string }
type TourFollowUpField = 'buyerFeedback' | 'realtorNextStep';

const unavailableGate = { allowed: false, reason: 'TOURS_UNAVAILABLE', message: 'Tour requests are unavailable right now. Message your Realtor for help.' } as const;
const stages = DEFAULT_TEMPLATE.stages.map(({ key }) => key);
const minimumStage = DEFAULT_TEMPLATE.gates.tour_request.minStage;
const allowedTourStages = stages.slice(stages.indexOf(minimumStage));
const stageValues = Object.fromEntries(allowedTourStages.map((stage, index) => [`:stage${index}`, stage]));
const stageCondition = `#stage IN (${Object.keys(stageValues).join(', ')})`;
const isWriteConflict = (error: unknown) => error instanceof Error && (
  error.name === 'TransactionConflictException' || error.name === 'TransactionCanceledException'
);

function tourDto(record: TourRecord, viewer: 'BUYER' | 'REALTOR'): TourRequest {
  const { householdId, listingId, buyerName, listing, status, requestedAt, requestedTime, response, respondedAt,
    scheduledAt, buyerFeedback, realtorNextStep } = record;
  return { householdId, listingId, buyerName, listing, status, requestedAt, requestedTime, response, respondedAt,
    scheduledAt, buyerFeedback, ...(viewer === 'REALTOR' && { realtorNextStep }) };
}

export function createDynamoListingActionsRepo({ tableName, client, now = () => new Date() }: {
  tableName: string;
  client?: DynamoDBDocumentClient;
  now?: () => Date;
}) {
  const db = client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  const access = createHouseholdAccess({ tableName, client: db });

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
      access.queryByPrefix<{ SK: string; userId: string; listingId: string; reaction: ListingReaction }>(PK, prefixes.reactions),
      access.queryByPrefix<TourRecord & Key>(PK, prefixes.tours),
    ]);
    return {
      gate: pairing ? gate : unavailableGate,
      reactions: Object.fromEntries(reactions.filter(({ SK, userId: actor, listingId, reaction }) => actor === userId
        && keys.reaction(householdId, listingId, userId).SK === SK && listingReactions.includes(reaction))
        .map(({ listingId, reaction }) => [listingId, reaction])),
      tours: Object.fromEntries(tours.filter((tour) => tour.householdId === householdId
        && keys.tourRequest(householdId, tour.listingId).SK === tour.SK)
        .map((tour) => [tour.listingId, tourDto(tour, 'BUYER')])),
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
    if (existing) return tourDto(existing, 'BUYER');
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
      return tourDto(record, 'BUYER');
    } catch (error) {
      if (!isWriteConflict(error)) throw error;
      const current = await buyerTourAccess(userId, householdId, listingId);
      const saved = await access.get<TourRecord>(key);
      if (saved) return tourDto(saved, 'BUYER');
      assertTourGate(current.gate);
      throw new ConflictError('The listing or Realtor pairing changed. Try requesting the tour again.');
    }
  }

  async function listHouseholdTours(userId: string, householdId: string) {
    const { pairing } = await access.requireRealtor(userId, householdId);
    const { PK } = keys.household(householdId);
    const tours = await access.queryByPrefix<TourRecord & Key>(PK, prefixes.tours);
    return tours.filter((tour) => tour.householdId === householdId
      && keys.tourRequest(householdId, tour.listingId).SK === tour.SK
      && tourBelongsTo(tour, pairing)).map((tour) => tourDto(tour, 'REALTOR'))
      .sort((left, right) => right.requestedAt.localeCompare(left.requestedAt));
  }

  async function listRealtorTours(userId: string): Promise<TourRequest[]> {
    const profiles = await access.queryByPrefix<{ PK: string; GSI1SK: string; userId: string }>(keys.realtorByUser(userId, '').GSI1PK, prefixes.realtors, true);
    const requests = await Promise.all(profiles.filter((profile) => profile.userId === userId && profile.GSI1SK === profile.PK)
      .map((profile) => access.queryByPrefix<TourRecord & Key>(profile.PK, prefixes.tours, true)));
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
    return records.filter((record): record is TourRecord => Boolean(record)).map((tour) => tourDto(tour, 'REALTOR'))
      .sort((left, right) => Number(right.status === 'requested') - Number(left.status === 'requested')
        || right.requestedAt.localeCompare(left.requestedAt));
  }

  async function assignedTour(householdId: string, listingId: string, pairing: PrimaryPairing) {
    const tour = await access.get<TourRecord>(keys.tourRequest(householdId, listingId));
    if (!tour || !tourBelongsTo(tour, pairing)) throw new NotFoundError('Tour request');
    return tour;
  }

  async function respondToTour(userId: string, householdId: string, listingId: string, input: TourResponseInput) {
    const { pairing } = await access.requireRealtor(userId, householdId);
    const key = keys.tourRequest(householdId, listingId);
    const existing = await assignedTour(householdId, listingId, pairing);
    const scheduledAt = input.scheduledAt;
    const backfill = existing.status === 'scheduled' && input.status === 'scheduled' && existing.response === input.response
      && !existing.scheduledAt && scheduledAt;
    function previousResponse(tour: TourRecord) {
      if (tour.status === input.status && tour.response === input.response
        && (scheduledAt === undefined || scheduledAt === tour.scheduledAt)) return tourDto(tour, 'REALTOR');
      throw new ConflictError('This tour request already has a response.');
    }
    if (existing.status !== 'requested' && !backfill) return previousResponse(existing);
    const respondedAt = now().toISOString();
    if (scheduledAt && !backfill && scheduledAt <= respondedAt) {
      throw new AppError('Choose a time in the future to confirm this tour.', 400, 'TOUR_TIME_IN_PAST');
    }
    const scope = 'realtorId = :realtor AND pairingId = :pairing';
    const pairingValues = { ':realtor': pairing.realtorId, ':pairing': pairing.pairingId };
    const responseUpdate = backfill ? {
      ConditionExpression: '#status = :status AND #response = :response AND attribute_not_exists(#scheduledAt) AND ' + scope,
      UpdateExpression: 'SET #scheduledAt = :scheduledAt',
      ExpressionAttributeNames: { '#status': 'status', '#response': 'response', '#scheduledAt': 'scheduledAt' },
      ExpressionAttributeValues: { ...pairingValues, ':status': input.status, ':response': input.response, ':scheduledAt': scheduledAt },
    } : {
      ConditionExpression: '#status = :requested AND ' + scope,
      UpdateExpression: 'SET #status = :status, #response = :response, respondedAt = :respondedAt, respondedBy = :respondedBy'
        + (scheduledAt ? ', #scheduledAt = :scheduledAt' : ''),
      ExpressionAttributeNames: { '#status': 'status', '#response': 'response', ...(scheduledAt && { '#scheduledAt': 'scheduledAt' }) },
      ExpressionAttributeValues: { ...pairingValues, ':requested': 'requested', ':status': input.status, ':response': input.response,
        ':respondedAt': respondedAt, ':respondedBy': userId, ...(scheduledAt && { ':scheduledAt': scheduledAt }) },
    };
    try {
      await db.send(new TransactWriteCommand({ TransactItems: [
        access.activeHouseholdCheck(householdId),
        ...access.primaryPairingChecks(householdId, pairing),
        { Update: { TableName: tableName, Key: key, ...responseUpdate } },
      ] }));
      return tourDto(backfill ? { ...existing, scheduledAt } : { ...existing, ...input, respondedAt }, 'REALTOR');
    } catch (error) {
      if (!isWriteConflict(error)) throw error;
      const current = await access.requireRealtor(userId, householdId);
      const saved = await assignedTour(householdId, listingId, current.pairing);
      if (saved.status !== 'requested') return previousResponse(saved);
      throw new ConflictError('The tour changed. Try responding again.');
    }
  }

  async function saveTourFollowUp(userId: string, householdId: string, listingId: string, field: TourFollowUpField, text: string) {
    const viewer = field === 'buyerFeedback' ? 'BUYER' : 'REALTOR';
    const buyer = viewer === 'BUYER';
    const readAuthorized = async () => {
      if (buyer) await access.requireBuyer(userId, householdId);
      const pairing = buyer ? await access.primaryPairing(householdId) : (await access.requireRealtor(userId, householdId)).pairing;
      if (!pairing) throw new NotFoundError('Tour request');
      const tour = await assignedTour(householdId, listingId, pairing);
      if (buyer && tour.buyerUserId !== userId) throw new NotFoundError('Tour request');
      return { pairing, tour };
    };
    const { pairing, tour } = await readAuthorized();
    const updatedAt = now().toISOString();
    if (tour.status !== 'scheduled' || !tour.scheduledAt || tour.scheduledAt > updatedAt) {
      throw new AppError('Follow-up opens after the confirmed tour time.', 409, 'TOUR_FOLLOW_UP_UNAVAILABLE');
    }
    if (tour[field]?.text === text) return tourDto(tour, viewer);
    const entry = { text, updatedAt };
    try {
      await db.send(new TransactWriteCommand({ TransactItems: [
        access.activeHouseholdCheck(householdId),
        ...(buyer ? [access.memberCheck(userId, householdId)] : []),
        ...access.primaryPairingChecks(householdId, pairing),
        { Update: {
          TableName: tableName, Key: keys.tourRequest(householdId, listingId),
          ConditionExpression: '#status = :scheduled AND #scheduledAt = :time AND realtorId = :realtor AND pairingId = :pairing'
            + (buyer ? ' AND buyerUserId = :buyer' : '') + ' AND (attribute_not_exists(#field) OR #field.#text <> :text)',
          UpdateExpression: 'SET #field = :entry',
          ExpressionAttributeNames: { '#status': 'status', '#scheduledAt': 'scheduledAt', '#field': field, '#text': 'text' },
          ExpressionAttributeValues: { ':scheduled': 'scheduled', ':time': tour.scheduledAt, ':realtor': pairing.realtorId,
            ':pairing': pairing.pairingId, ':entry': entry, ':text': text, ...(buyer && { ':buyer': userId }) },
        } },
      ] }));
      const current = await readAuthorized();
      return tourDto(current.tour, viewer);
    } catch (error) {
      if (!isWriteConflict(error)) throw error;
      const current = await readAuthorized();
      if (current.tour[field]?.text === text) return tourDto(current.tour, viewer);
      throw new ConflictError('The tour changed. Try saving again.');
    }
  }

  return { getBuyerActions, setReaction, requestTour, listRealtorTours, listHouseholdTours, respondToTour, saveTourFollowUp };
}

export type ListingActionsRepo = ReturnType<typeof createDynamoListingActionsRepo>;
