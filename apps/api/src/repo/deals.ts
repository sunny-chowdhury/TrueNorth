import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, TransactWriteCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import {
  DEFAULT_TEMPLATE, keys, prefixes, LOST_DEAL_STATUSES, dealDateKinds, dealTaskKinds, dealTasks, nextTransition, offerStatusChoices, stageOrder,
  StartOffer, UpdateOffer, type DealDateKind, type DealDeadline, type DealWorkspace, type Key, type OfferDeal, type StageKey,
} from '@turnnorth/shared';
import { ConflictError, NotFoundError } from '../utils/errors';
import { createHouseholdAccess, type PrimaryPairing } from './householdAccess';

type TxItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];
type StoredDeal = OfferDeal & { realtorId: string; pairingId: string; createdBy: string };
type DeadlineRow = Key & { householdId: string; dealId: string; kind: DealDateKind; dueOn: string; pairingId: string };
interface Journey { stage: StageKey; enteredAt?: string; paused?: boolean; readiness?: { buyerAgreement?: unknown }; }

const isFinished = (deal: OfferDeal) => LOST_DEAL_STATUSES.includes(deal.status) || deal.status === 'closed';
const isConflict = (error: unknown) => error instanceof Error
  && ['TransactionCanceledException', 'TransactionConflictException'].includes(error.name);

function dto({ householdId, dealId, propertyAddress, offerPrice, dates, status, version, createdAt, updatedAt, taskProgress }: StoredDeal): OfferDeal {
  return { householdId, dealId, propertyAddress, offerPrice, dates, status, version, createdAt, updatedAt, taskProgress };
}

function relevantDeadline(deal: OfferDeal, kind: DealDateKind) {
  if (isFinished(deal)) return undefined;
  if (deal.status === 'accepted' ? kind === 'offer_expiration' : kind !== 'offer_expiration') return undefined;
  if (kind !== 'offer_expiration' && deal.taskProgress?.[kind]?.completedAt) return undefined;
  return deal.dates[kind];
}

export function createDynamoDealRepository({ tableName, client, now = () => new Date() }: {
  tableName: string; client?: DynamoDBDocumentClient; now?: () => Date;
}) {
  const db = client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  const access = createHouseholdAccess({ tableName, client: db });
  const readJourney = (id: string) => access.get<Journey>(keys.journey(id));
  const readLock = (id: string) => access.get<{ dealId: string }>(keys.activeDeal(id));
  const readDeal = (id: string, dealId: string) => access.get<StoredDeal>(keys.deal(id, dealId));
  const newRow = (Item: Record<string, unknown>): TxItem => ({
    Put: { TableName: tableName, Item, ConditionExpression: 'attribute_not_exists(PK)' },
  });
  const visibleToRealtor = (deal: StoredDeal, pairing: PrimaryPairing) =>
    deal.realtorId === pairing.realtorId && deal.pairingId === pairing.pairingId;

  function journeyChange(id: string, pairing: PrimaryPairing, journey: Journey, deal: StoredDeal, at: string) {
    const transition = nextTransition(journey, {
      consentsComplete: true, preferencesMinimum: true, buyerAgreementCompleted: Boolean(journey.readiness?.buyerAgreement),
      preApprovalProvided: false, activeDeal: { status: deal.status, contingenciesCleared: false, closeRecorded: false },
    }, DEFAULT_TEMPLATE);
    const condition = '#stage = :stage AND (attribute_not_exists(#paused) OR #paused = :false)';
    const names = { '#stage': 'stage', '#paused': 'paused' };
    const values = { ':stage': journey.stage, ':false': false };
    const changes: TxItem[] = [];
    if (transition) {
      const index = keys.journeyByRealtor(pairing.realtorId, stageOrder(DEFAULT_TEMPLATE, transition.to), at, id);
      changes.push({ Update: {
        TableName: tableName, Key: keys.journey(id), ConditionExpression: condition,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: { ...values, ':next': transition.to, ':at': at, ':trigger': transition.trigger,
          ':indexPK': index.GSI2PK, ':indexSK': index.GSI2SK },
        UpdateExpression: 'SET #stage = :next, enteredAt = :at, lastTransitionTrigger = :trigger, GSI2PK = :indexPK, GSI2SK = :indexSK',
      } }, newRow({ ...keys.stageEvent(id, at), type: 'journey.advanced',
        actorId: pairing.userId, occurredAt: at, previousStage: transition.from, stage: transition.to, trigger: transition.trigger, dealId: deal.dealId }));
    } else {
      changes.push({ ConditionCheck: { TableName: tableName, Key: keys.journey(id), ConditionExpression: condition,
        ExpressionAttributeNames: names, ExpressionAttributeValues: values } });
    }
    return { stage: transition?.to ?? journey.stage, changes };
  }

  function deadlineChanges(next: StoredDeal, previous?: StoredDeal): TxItem[] {
    return dealDateKinds.flatMap<TxItem>((kind) => {
      const oldDay = previous && relevantDeadline(previous, kind);
      const newDay = relevantDeadline(next, kind);
      if (oldDay === newDay) return [];
      const changes: TxItem[] = [];
      if (oldDay) changes.push({ Delete: { TableName: tableName, Key: keys.keyDate(next.realtorId, oldDay, next.dealId, kind) } });
      if (newDay) changes.push({ Put: { TableName: tableName, Item: {
        ...keys.keyDate(next.realtorId, newDay, next.dealId, kind), householdId: next.householdId,
        dealId: next.dealId, pairingId: next.pairingId, dueOn: newDay, kind,
      } } });
      return changes;
    });
  }

  function event(deal: StoredDeal, actorId: string) {
    return newRow({ ...keys.dealEvent(deal.householdId, deal.dealId, deal.version),
      type: deal.version === 1 ? 'offer.started' : 'offer.updated', actorId, occurredAt: deal.updatedAt, snapshot: dto(deal) });
  }

  function timestamp(journey: Journey, previous?: StoredDeal) {
    const earlier = [journey.enteredAt, previous?.updatedAt].map((time) => time ? Date.parse(time) + 1 : 0)
      .filter(Number.isFinite);
    return new Date(Math.max(now().getTime(), ...earlier)).toISOString();
  }

  async function workspace(householdId: string, pairing?: PrimaryPairing): Promise<DealWorkspace> {
    const [journey, lock, rows] = await Promise.all([
      readJourney(householdId), readLock(householdId), access.queryByPrefix<StoredDeal & Key>(keys.household(householdId).PK, prefixes.deals),
    ]);
    const deals = rows.filter((row) => row.householdId === householdId && row.SK === keys.deal(householdId, row.dealId).SK
      && (!pairing || visibleToRealtor(row, pairing)));
    const active = deals.find((deal) => deal.dealId === lock?.dealId && !isFinished(deal));
    return {
      stage: journey?.stage ?? null, canStartOffer: Boolean(pairing && !journey?.paused && journey?.stage === 'search_tour' && !lock),
      activeDeal: active ? dto(active) : null,
      pastDeals: deals.filter((deal) => deal.dealId !== active?.dealId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(dto),
    };
  }

  async function start(userId: string, id: string, unparsed: StartOffer) {
    const input = StartOffer.parse(unparsed);
    const { pairing } = await access.requireRealtor(userId, id);
    const dealId = input.requestId.toLowerCase();
    const [existing, journey] = await Promise.all([readDeal(id, dealId), readJourney(id)]);
    function previousResponse(existing: StoredDeal) {
      if (!visibleToRealtor(existing, pairing) || existing.propertyAddress !== input.propertyAddress) {
        throw new ConflictError('This offer request was already used.');
      }
      return { deal: dto(existing), stage: journey?.stage ?? null };
    }
    if (existing) return previousResponse(existing);
    if (!journey || journey.paused || journey.stage !== 'search_tour') {
      throw new ConflictError('Start an offer when the buyer reaches Search & Tour.');
    }

    const at = timestamp(journey);
    const deal: StoredDeal = { householdId: id, dealId, propertyAddress: input.propertyAddress, offerPrice: input.offerPrice,
      dates: input.dates, status: 'drafting', version: 1, createdAt: at, updatedAt: at,
      realtorId: pairing.realtorId, pairingId: pairing.pairingId, createdBy: userId };
    const transition = journeyChange(id, pairing, journey, deal, at);
    try {
      await db.send(new TransactWriteCommand({ TransactItems: [
        access.activeHouseholdCheck(id), ...access.primaryPairingChecks(id, pairing), ...transition.changes,
        newRow({ ...keys.activeDeal(id), dealId }), newRow({ ...keys.deal(id, dealId), ...deal }),
        event(deal, userId), ...deadlineChanges(deal),
      ] }));
      return { deal: dto(deal), stage: transition.stage };
    } catch (error) {
      if (!isConflict(error)) throw error;
      await access.requireRealtor(userId, id);
      const saved = await readDeal(id, dealId);
      if (saved) return { ...previousResponse(saved), stage: (await readJourney(id))?.stage ?? null };
      throw new ConflictError('An offer or the buyer’s stage already changed. Refresh their Deal tab.');
    }
  }

  async function update(userId: string, id: string, dealId: string, unparsed: UpdateOffer) {
    const input = UpdateOffer.parse(unparsed);
    const { pairing } = await access.requireRealtor(userId, id);
    const [existing, journey, lock] = await Promise.all([readDeal(id, dealId), readJourney(id), readLock(id)]);
    if (!existing || !visibleToRealtor(existing, pairing)) throw new NotFoundError('Deal');
    if (!journey || journey.paused) throw new ConflictError('The buyer’s journey is paused or unavailable.');
    if (existing.version !== input.version || lock?.dealId !== dealId || isFinished(existing)) {
      throw new ConflictError('This offer changed. Refresh it before editing.');
    }
    const status = input.status ?? existing.status;
    if (status !== existing.status && !offerStatusChoices(existing.status).includes(status)) {
      throw new ConflictError('That status is unavailable for this offer.');
    }
    const at = timestamp(journey, existing);
    const deal: StoredDeal = { ...existing, status, dates: input.dates ?? existing.dates,
      offerPrice: input.offerPrice === undefined ? existing.offerPrice : input.offerPrice, updatedAt: at, version: existing.version + 1 };
    let taskChanged = false;
    if (input.task) {
      const { kind, owner, completed } = input.task;
      const task = dealTasks(deal).find((task) => task.kind === kind);
      if (existing.status !== 'accepted' || deal.status !== 'accepted' || !task) {
        throw new ConflictError('This task requires a date on the active accepted offer.');
      }
      taskChanged = (owner !== undefined && owner !== task.owner) || (completed !== undefined && completed !== task.completed);
      if (taskChanged) {
        const progress = { ...deal.taskProgress?.[kind] };
        if (owner !== undefined) progress.owner = owner;
        if (completed === true) progress.completedAt ??= at;
        if (completed === false) delete progress.completedAt;
        deal.taskProgress = { ...deal.taskProgress, [kind]: progress };
      }
    }
    if (deal.taskProgress && dealTaskKinds.some((kind) => !deal.dates[kind] && deal.taskProgress?.[kind])) {
      const progress = { ...deal.taskProgress };
      for (const kind of dealTaskKinds) if (!deal.dates[kind]) delete progress[kind];
      deal.taskProgress = progress;
    }
    if (!taskChanged && deal.status === existing.status && deal.offerPrice === existing.offerPrice
      && dealDateKinds.every((kind) => deal.dates[kind] === existing.dates[kind])) {
      return { stage: journey.stage, deal: dto(existing) };
    }
    const transition = journeyChange(id, pairing, journey, deal, at);
    const lockCheck = { TableName: tableName, Key: keys.activeDeal(id), ConditionExpression: 'dealId = :dealId',
      ExpressionAttributeValues: { ':dealId': dealId } };
    try {
      await db.send(new TransactWriteCommand({ TransactItems: [
        access.activeHouseholdCheck(id), ...access.primaryPairingChecks(id, pairing), ...transition.changes,
        isFinished(deal) ? { Delete: lockCheck } : { ConditionCheck: lockCheck },
        { Put: { TableName: tableName, Item: { ...keys.deal(id, dealId), ...deal },
          ConditionExpression: '#version = :version AND pairingId = :pairing',
          ExpressionAttributeNames: { '#version': 'version' },
          ExpressionAttributeValues: { ':version': input.version, ':pairing': pairing.pairingId },
        } }, event(deal, userId), ...deadlineChanges(deal, existing),
      ] }));
      return { deal: dto(deal), stage: transition.stage };
    } catch (error) {
      if (!isConflict(error)) throw error;
      await access.requireRealtor(userId, id);
      throw new ConflictError('This offer changed. Refresh it before editing.');
    }
  }

  async function listRealtorDeadlines(userId: string): Promise<DealDeadline[]> {
    const profiles = await access.queryByPrefix<{ PK: string; SK: string; userId: string }>(keys.realtorByUser(userId, '').GSI1PK, prefixes.realtors, true);
    const deadlines = (await Promise.all(profiles.filter(({ PK, SK, userId: owner }) => owner === userId
      && PK.startsWith(prefixes.realtors) && SK === keys.realtor('').SK)
      .map(({ PK }) => access.queryByPrefix<DeadlineRow>(PK, prefixes.keyDates)))).flat();
    const households = new Map(await Promise.all([...new Set(deadlines.map(({ householdId }) => householdId))]
      .map(async (id) => {
        try {
          const authorized = await access.requireRealtor(userId, id);
          const [lock, journey] = await Promise.all([readLock(id), readJourney(id)]);
          const deal = lock && await readDeal(id, lock.dealId);
          return [id, deal && !journey?.paused ? { ...authorized, deal } : undefined] as const;
        } catch (error) {
          if (!(error instanceof NotFoundError)) throw error;
          return [id, undefined] as const;
        }
      })));
    return deadlines.flatMap<DealDeadline>((row) => {
      const household = households.get(row.householdId);
      if (!household || household.deal.dealId !== row.dealId || !visibleToRealtor(household.deal, household.pairing)
        || row.pairingId !== household.pairing.pairingId || !dealDateKinds.includes(row.kind)
        || relevantDeadline(household.deal, row.kind) !== row.dueOn) return [];
      return [{ householdId: row.householdId, buyerName: household.profile.displayName || 'Buyer household',
        dealId: row.dealId, kind: row.kind, dueOn: row.dueOn, propertyAddress: household.deal.propertyAddress }];
    }).sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.dealId.localeCompare(b.dealId));
  }

  return {
    start, update, listRealtorDeadlines,
    async getForRealtor(userId: string, id: string) {
      return workspace(id, (await access.requireRealtor(userId, id)).pairing);
    },
    async getForBuyer(userId: string, id: string) {
      await access.requireBuyer(userId, id);
      return workspace(id);
    },
  };
}

export type DealRepo = ReturnType<typeof createDynamoDealRepository>;
