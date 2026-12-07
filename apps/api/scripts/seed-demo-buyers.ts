import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { buyerConsentVersion, householdThreadId, keys, prefixes, PRIMARY_REALTOR_PERMISSIONS, sha256Hex, type StageKey } from '@turnnorth/shared';
import { createDynamoDealRepository } from '../src/repo/deals';
import { createDynamoHouseholdReadinessRepo } from '../src/repo/householdReadiness';
import { createDynamoListingActionsRepo } from '../src/repo/listingActions';
import { createDynamoMessagingRepo } from '../src/repo/messaging';
import { createDynamoRealtorPipelineRepo } from '../src/repo/realtorPipeline';
import type { UserRecord } from '../src/repo/users';
import { createDynamoZillowFeedRepo } from '../src/repo/zillowFeed';

const tableName = 'truenorth-dev-main';
const messagesTable = 'truenorth-dev-messages';
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'us-east-1' }), { marshallOptions: { removeUndefinedValues: true } });
const options = { tableName, client };
const fixtureId = 'turnnorth-demo-buyers-v1';
const hour = 3_600_000;

type DemoBuyer = {
  name: string; area: string; budget: number;
  phase: 'waiting' | 'ready' | 'agreement' | 'tour-request' | 'tour-scheduled' | 'tour-feedback' | 'draft' | 'submitted' | 'contract';
  unreadMessage?: string;
};

const buyers: DemoBuyer[] = [
  { name: 'Asha Patel', area: 'Scottsdale', budget: 720_000, phase: 'waiting' },
  { name: 'Noah & Elena Rivera', area: 'Tempe', budget: 510_000, phase: 'ready', unreadMessage: 'We finished setup. What do you need from us to get ready to tour?' },
  { name: 'Priya Rao', area: 'Chandler', budget: 650_000, phase: 'agreement' },
  { name: 'Mateo Serrano', area: 'Mesa', budget: 490_000, phase: 'tour-request' },
  { name: 'Jordan Kim', area: 'Phoenix', budget: 585_000, phase: 'tour-scheduled' },
  { name: 'Leah & Max Bennett', area: 'Gilbert', budget: 740_000, phase: 'tour-feedback', unreadMessage: 'We liked the light and the backyard. Could you find out how old the roof is?' },
  { name: 'Samira Ellis', area: 'Tempe', budget: 530_000, phase: 'draft' },
  { name: 'Daniel Cho', area: 'Peoria', budget: 565_000, phase: 'submitted' },
  { name: 'Eva Brooks', area: 'Phoenix', budget: 695_000, phase: 'contract' },
  { name: 'Olivia & Theo Martin', area: 'Scottsdale', budget: 835_000, phase: 'contract' },
];

interface RealtorProfile { userId: string; realtorId: string; firmId: string }
const day = (offset: number) => new Date(Date.now() + (offset * 24 - 7) * hour).toISOString().slice(0, 10);

async function loadRealtor(email: string) {
  const matches = await client.send(new QueryCommand({ TableName: tableName, IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :email', ExpressionAttributeValues: { ':email': keys.userByEmail(email, '').GSI1PK } }));
  const users = (matches.Items ?? []).filter((user) => user.email === email && user.status === 'active' && user.roles?.includes('REALTOR'));
  if (matches.LastEvaluatedKey || users.length !== 1) throw new Error('Expected one active dev Realtor account for the supplied email.');
  const userId = users[0]!.userId as string;
  const { Item: user } = await client.send(new GetCommand({ TableName: tableName, ConsistentRead: true, Key: keys.user(userId) }));
  if (user?.email !== email || user?.status !== 'active' || !user?.roles?.includes('REALTOR')) throw new Error('Dev Realtor could not be verified.');
  const profiles = await client.send(new QueryCommand({ TableName: tableName, IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :user AND begins_with(GSI1SK, :prefix)',
    ExpressionAttributeValues: { ':user': keys.realtorByUser(userId, '').GSI1PK, ':prefix': prefixes.realtors }, Limit: 2 }));
  if (profiles.LastEvaluatedKey || profiles.Items?.length !== 1) throw new Error('The Realtor must have one existing dev Realtor profile.');
  const candidate = profiles.Items[0]! as RealtorProfile;
  if (!candidate.realtorId || !candidate.firmId) throw new Error('The dev Realtor profile is incomplete.');
  const { Item: profile } = await client.send(new GetCommand({ TableName: tableName, ConsistentRead: true, Key: keys.realtor(candidate.realtorId) }));
  if (profile?.userId !== userId || profile.firmId !== candidate.firmId) throw new Error('Dev Realtor profile ownership could not be verified.');
  return { user: user as UserRecord, profile: candidate };
}

async function createHousehold(fixture: DemoBuyer, index: number, realtor: UserRecord, { realtorId, firmId }: RealtorProfile) {
  const hash = sha256Hex(`${fixtureId}/${realtor.userId}/${index}`);
  const householdId = 'demo-' + hash.slice(0, 24);
  const buyerId = 'demo-' + hash.slice(24, 48);
  const pairingId = 'demo-' + hash.slice(40, 64);
  const { Item: existing } = await client.send(new GetCommand({ TableName: tableName, ConsistentRead: true, Key: keys.household(householdId) }));
  if (existing) {
    if (existing.demoFixture !== fixtureId || existing.createdBy !== realtor.userId) throw new Error('Demo Households must have the expected fixture marker and owner.');
    return { householdId, buyerId, pairingId };
  }
  const displayName = fixture.name + ' (Demo)';
  const email = `buyer-${hash.slice(0, 12)}@example.test`;
  const enteredAt = new Date(Date.now() - (index + 1) * hour).toISOString();
  const pending = fixture.phase === 'waiting';
  const stage: StageKey = pending ? 'get_started' : 'get_ready';
  const member = { userId: buyerId, memberRole: 'OWNER', canSign: true };
  const preferences = { locations: [fixture.area], budgetMax: fixture.budget, bedsMin: 3, bathsMin: 2 };
  const consents = { terms: true, privacy: true, dataSharing: true, version: buyerConsentVersion };
  const items: Record<string, unknown>[] = [
    { ...keys.user(buyerId), ...keys.userByEmail(email, buyerId), userId: buyerId, name: displayName, email,
      cognitoSub: `fictional:${buyerId}`, createdAt: enteredAt, status: 'active', roles: ['BUYER'] },
    { ...keys.household(householdId), ...keys.householdByFirm(firmId, householdId), householdId, firmId, displayName,
      realtorName: realtor.name || 'Your Realtor', members: [member], timezone: 'America/Phoenix', createdBy: realtor.userId,
      onboardingStep: pending ? 'pending' : 'completed', ...(pending ? {} : { onboardedAt: enteredAt }) },
    { ...keys.member(householdId, buyerId), ...keys.memberByUser(buyerId, householdId), ...member, joinedAt: enteredAt },
    { ...keys.buyerHousehold(buyerId), householdId },
    { ...keys.pairing(householdId, realtorId, pairingId), ...keys.pairingByRealtor(realtorId, householdId, pairingId),
      householdId, realtorId, pairingId, firmId, role: 'PRIMARY', status: 'active', permissions: PRIMARY_REALTOR_PERMISSIONS,
      createdAt: enteredAt, acceptedAt: enteredAt },
    { ...keys.pairingState(householdId), primaryRealtorId: realtorId, firmId, activeCount: 1 },
    { ...keys.activeLock(householdId, realtorId), pairingId },
    { ...keys.journey(householdId), ...keys.journeyByRealtor(realtorId, pending ? 1 : 2, enteredAt, householdId), stage, enteredAt, templateId: 'default-az' },
    ...(!pending ? [
      { ...keys.prefsCurrent(householdId), preferences, consents, completedAt: enteredAt, version: 1, updatedAt: enteredAt, updatedBy: buyerId },
      { ...keys.prefsVersion(householdId, 1), preferences, version: 1, updatedAt: enteredAt, updatedBy: buyerId },
      { ...keys.buyerConsent(buyerId, householdId), ...consents, acceptedAt: enteredAt, buyerUserId: buyerId, householdId, realtorId },
      { ...keys.stageEvent(householdId, enteredAt), type: 'onboarding.completed', previousStage: 'get_started', stage, actorId: buyerId, occurredAt: enteredAt },
    ] : []),
  ];
  await client.send(new TransactWriteCommand({ TransactItems: items.map((Item) => ({ Put: {
    TableName: tableName, Item: { ...Item, demoFixture: fixtureId }, ConditionExpression: 'attribute_not_exists(PK)',
  } })) }));
  return { householdId, buyerId, pairingId };
}

async function run(email: string) {
  const { user: realtor, profile } = await loadRealtor(email);
  const readiness = createDynamoHouseholdReadinessRepo(options);
  const feed = createDynamoZillowFeedRepo(options);
  const tours = createDynamoListingActionsRepo(options);
  const pastTours = createDynamoListingActionsRepo({ ...options, now: () => new Date(Date.now() - 48 * hour) });
  const deals = createDynamoDealRepository(options);
  const messages = createDynamoMessagingRepo({ mainTable: tableName, messagesTable, client });

  const fixtureHouseholdIds = new Set<string>();
  for (const [index, fixture] of buyers.entries()) {
    const { householdId, buyerId, pairingId } = await createHousehold(fixture, index, realtor, profile);
    fixtureHouseholdIds.add(householdId);
    if (fixture.phase === 'waiting') continue;
    const actor = { userId: buyerId, role: 'BUYER' } as const;
    const threadId = householdThreadId(householdId, pairingId);
    if (fixture.unreadMessage) {
      await messages.sendMessage(actor, threadId, { text: fixture.unreadMessage, clientMsgId: 'demo-v1-first-message' });
    }
    const propertyId = String(999990001 + index);
    const { item } = await feed.sendListing(realtor.userId, {
      householdId, url: `https://www.zillow.com/homedetails/Demo-Property-${fixture.area}/${propertyId}_zpid/`,
      propertyId, beds: index % 3 + 2, baths: 2.5, sqft: 1450 + 120 * index,
    });
    if (fixture.phase !== 'ready') await readiness.record(realtor.userId, householdId, 'record_agreement');
    if (fixture.phase === 'agreement' || fixture.phase === 'ready') continue;
    await readiness.record(realtor.userId, householdId, 'record_preapproval');
    const actionState = await tours.getBuyerActions(buyerId, householdId);
    if (!actionState.reactions[item.listingId]) await tours.setReaction(buyerId, householdId, item.listingId, index % 2 ? 'love' : 'maybe');

    if (fixture.phase.startsWith('tour-')) {
      const past = fixture.phase === 'tour-feedback';
      const handler = past ? pastTours : tours;
      const request = await handler.requestTour(buyerId, householdId, item.listingId, { requestedTime: 'Afternoon works best.' });
      if (request.status === 'requested' && fixture.phase !== 'tour-request') {
        await handler.respondToTour(realtor.userId, householdId, item.listingId, { status: 'scheduled',
          response: 'Demo appointment. Meet at the front entrance.',
          scheduledAt: new Date(Date.now() + (past ? -24 : 48) * hour).toISOString(),
        });
      }
      if (past) await tours.saveTourFollowUp(buyerId, householdId, item.listingId, 'buyerFeedback', 'Great layout and light. We would like to see one more home before deciding.');
      continue;
    }

    const { deal } = await deals.start(realtor.userId, householdId, {
      requestId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, propertyAddress: `Demo property in ${fixture.area}, AZ`,
      offerPrice: fixture.budget - 12_000,
      dates: fixture.phase === 'draft' ? {} : { offer_expiration: day(1) },
    });
    const submitted = fixture.phase !== 'draft' && deal.status === 'drafting'
      ? (await deals.update(realtor.userId, householdId, deal.dealId, { version: deal.version, status: 'submitted' })).deal
      : deal;
    if (fixture.phase === 'contract' && submitted.status === 'submitted') {
      await deals.update(realtor.userId, householdId, deal.dealId, { version: submitted.version, status: 'accepted',
        dates: { inspection: day(index === 8 ? 1 : 2), financing: day(5), closing: day(21) } });
    }
  }
  const saved = (await createDynamoRealtorPipelineRepo(options).listBuyers(realtor.userId))
    .filter((buyer) => fixtureHouseholdIds.has(buyer.householdId));
  if (saved.length !== buyers.length) throw new Error(`Expected ${buyers.length} demo Households in Pipeline. Found ${saved.length}.`);
  console.log(`Verified ${saved.length} demo Households in the Realtor's dev Pipeline.`);
  for (const buyer of saved) console.log(`${buyer.displayName} · ${buyer.stage ?? 'stage not set'}`);
  console.log(`Upcoming demo deadlines verified: ${(await deals.listRealtorDeadlines(realtor.userId)).filter((item) => fixtureHouseholdIds.has(item.householdId) && item.dueOn <= day(7)).length}`);
}

const [environment, apply, email] = process.argv.slice(2);
if (environment !== '--dev' || apply !== '--apply' || !email || process.argv.length !== 5) {
  console.error('Usage: npx tsx apps/api/scripts/seed-demo-buyers.ts --dev --apply <realtor-email>');
  process.exitCode = 1;
} else {
  void run(email.trim().toLowerCase()).catch((failure: unknown) => {
    console.error(failure instanceof Error ? failure.message : 'Unable to seed demo buyers.');
    process.exitCode = 1;
  });
}
