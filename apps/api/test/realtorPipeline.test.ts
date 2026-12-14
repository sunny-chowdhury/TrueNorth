import assert from 'node:assert/strict';
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { buyerConsentVersion, keys } from '@turnnorth/shared';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createDynamoDealRepository } from '../src/repo/deals';
import { createDynamoHouseholdOnboardingRepo } from '../src/repo/householdOnboarding';
import { createDynamoHouseholdReadinessRepo } from '../src/repo/householdReadiness';
import { createDynamoListingActionsRepo } from '../src/repo/listingActions';
import { createDynamoMessagingRepo } from '../src/repo/messaging';
import { createDynamoRealtorPipelineRepo } from '../src/repo/realtorPipeline';
import { createDynamoUserRepo } from '../src/repo/users';
import { createDynamoZillowFeedRepo } from '../src/repo/zillowFeed';
import { inMemoryDynamo } from './support/inMemoryDynamo';

it('continuously reflects the active Realtor Household, checklist, sent listings, and direct thread', async () => {
  const client = inMemoryDynamo();
  const tableName = 'pipeline';
  const options = { tableName, client };
  const users = createDynamoUserRepo(options);
  const onboarding = createDynamoHouseholdOnboardingRepo(options);
  const ready = createDynamoHouseholdReadinessRepo(options);
  const listingActions = createDynamoListingActionsRepo(options);
  const realtor = await users.createFromIdToken({ sub: 'agent', email: 'agent@example.test', initialRole: 'REALTOR' });
  const outsider = await users.createFromIdToken({ sub: 'other-agent', email: 'other@example.test', initialRole: 'REALTOR' });
  const buyer = await users.createFromIdToken({ sub: 'buyer', email: 'buyer@example.test' });
  const { token } = await onboarding.createInvite(realtor, { email: buyer.email, buyerName: 'Avery' });
  const { household } = await onboarding.acceptInvite(buyer, token);
  assert(household);
  const { householdId } = household;
  const api = request(createApp({
    users, verify: async (sub) => ({ sub }),
    realtorPipeline: createDynamoRealtorPipelineRepo(options), readiness: ready, listingActions,
    deals: createDynamoDealRepository(options),
    messaging: createDynamoMessagingRepo({ mainTable: tableName, messagesTable: 'messages', client }),
  }));
  const agent = (test: request.Test, sub = realtor.cognitoSub) => test.auth(sub, { type: 'bearer' }).set('X-Active-Role', 'REALTOR');
  const workspace = `/api/v1/realtor/households/${householdId}`;
  const today = '/api/v1/realtor/today';
  const followUps = today + '?include=follow-ups';
  await agent(api.get('/api/v1/realtor/pipeline')).expect(200).expect(({ body }) => {
    expect(body.buyers).toMatchObject([{ householdId, stage: 'get_started', nextAction: 'Buyer to finish setup' }]);
  });
  await agent(api.get(workspace)).expect(200).expect(({ body }) => {
    expect(body.buyer).toMatchObject({ onboardingRequired: true, preferences: null, threadId: null, listings: [] });
  });
  await agent(api.get(today)).expect(200, { items: [] });
  await agent(api.get(followUps)).expect(200, { items: [], followUps: [] });
  await agent(api.get(workspace), outsider.cognitoSub).expect(404);
  await agent(api.get(today), outsider.cognitoSub).expect(200, { items: [] });
  await api.get(today).auth(buyer.cognitoSub, { type: 'bearer' }).expect(403);
  await agent(api.get('/api/v1/realtor/pipeline'), outsider.cognitoSub).expect(200, { buyers: [] });
  await api.get(workspace).auth(buyer.cognitoSub, { type: 'bearer' }).expect(403);

  await onboarding.completeOnboarding(buyer, {
    consentVersion: buyerConsentVersion, consents: { terms: true, privacy: true, dataSharing: true }, preferences: { locations: ['Tempe'] },
  });
  const { item } = await createDynamoZillowFeedRepo(options).sendListing(realtor.userId, {
    householdId, url: 'https://www.zillow.com/homedetails/Tempe/12345_zpid/', propertyId: '12345', beds: 3, baths: 2, sqft: 1800,
  });
  await listingActions.setReaction(buyer.userId, householdId, item.listingId, 'love');
  const different = 'a'.repeat(64);
  await client.send(new PutCommand({ TableName: tableName, Item: {
    ...keys.feedItem(householdId, different), status: 'sent', sentBy: outsider.userId, snapshot: { kind: 'zillow', ...item, listingId: different },
  } }));
  await listingActions.setReaction(buyer.userId, householdId, different, 'love');
  const { body } = await agent(api.get(workspace)).expect(200);
  expect(body.buyer).toMatchObject({
    stage: 'get_ready', nextAction: 'Record signed agreement', preferences: { locations: ['Tempe'] },
    listings: [{ listing: item, reactions: { love: 1 } }],
  });
  const thread = `/api/v1/threads/${body.buyer.threadId}`;
  await agent(api.get(thread)).expect(200).expect(({ body }) => expect(body.thread.title).toBe('Avery'));
  await agent(api.get(thread), outsider.cognitoSub).expect(404);
  const message = await api.post(thread + '/messages').auth(buyer.cognitoSub, { type: 'bearer' })
    .send({ text: 'Can we tour this home?', clientMsgId: 'buyer-message' }).expect(201);
  await agent(api.get(today)).expect(200).expect(({ body }) => {
    expect(body.items).toEqual([
      { kind: 'message', householdId, buyerName: 'Avery', unreadCount: 1 },
      { kind: 'readiness', householdId, buyerName: 'Avery', nextAction: 'Record signed agreement' },
    ]);
  });
  await agent(api.get(followUps)).expect(200).expect(({ body }) => {
    expect(body.followUps).toEqual([{
      householdId, buyerName: 'Avery', pendingTours: 0, recentBuyerReply: true, recentLovedHomes: 1,
    }]);
  });
  const threadKey = keys.thread(body.buyer.threadId);
  const { Item: metadata } = await client.send(new GetCommand({ TableName: 'messages', Key: threadKey }));
  assert(metadata?.lastMessageSenderRole === 'BUYER');
  const { lastMessageSenderId, lastMessageSenderRole, ...legacyMetadata } = metadata;
  await client.send(new PutCommand({ TableName: 'messages', Item: legacyMetadata }));
  await agent(api.get(followUps)).expect(200).expect(({ body }) => {
    expect(body.followUps).toMatchObject([{ recentBuyerReply: true }]);
  });
  await agent(api.get(followUps), outsider.cognitoSub).expect(200, { items: [], followUps: [] });
  await agent(api.post(thread + '/read')).send({ lastReadMsgId: message.body.id }).expect(204);
  await agent(api.get(today)).expect(200).expect(({ body }) => {
    expect(body.items).toMatchObject([{ kind: 'readiness', householdId }]);
  });
  await agent(api.get(followUps)).expect(200).expect(({ body }) => {
    expect(body.followUps).toMatchObject([{ recentBuyerReply: true }]);
  });
  await agent(api.post(thread + '/messages')).send({ text: 'I’ll check on availability.', clientMsgId: 'realtor-reply' }).expect(201);
  await agent(api.get(followUps)).expect(200).expect(({ body }) => {
    expect(body.followUps).toMatchObject([{ recentBuyerReply: false, recentLovedHomes: 1 }]);
  });
  await agent(api.get(workspace + '/tours'), outsider.cognitoSub).expect(404);

  await agent(api.patch(workspace + '/readiness')).send({ action: 'record_agreement' }).expect(200);
  await agent(api.get(today)).expect(200).expect(({ body }) => {
    expect(body.items).toMatchObject([{ kind: 'readiness', nextAction: 'Record or waive pre-approval' }]);
  });
  await agent(api.patch(workspace + '/readiness')).send({ action: 'waive_preapproval' }).expect(200);
  await listingActions.requestTour(buyer.userId, householdId, item.listingId, { requestedTime: 'Saturday' });
  await agent(api.get(today)).expect(200, { items: [{ kind: 'tour', householdId, buyerName: 'Avery',
    listingId: item.listingId, propertyId: '12345', availability: 'Saturday' }] });
  await agent(api.get(followUps)).expect(200).expect(({ body }) => {
    expect(body.followUps).toEqual([{
      householdId, buyerName: 'Avery', pendingTours: 1, recentBuyerReply: false, recentLovedHomes: 1,
    }]);
  });
  await agent(api.get(workspace + '/tours')).expect(200).expect(({ body }) => {
    expect(body.tours).toMatchObject([{ householdId, listingId: item.listingId, requestedTime: 'Saturday' }]);
  });
  await agent(api.get('/api/v1/realtor/pipeline')).expect(200).expect(({ body }) => {
    expect(body.buyers).toMatchObject([{ householdId, stage: 'search_tour' }]);
  });
  await agent(api.patch(`/api/v1/realtor/tours/${householdId}/${item.listingId}`))
    .send({ status: 'declined', response: 'The home is no longer available.' }).expect(200);
  await agent(api.get(today)).expect(200, { items: [] });
  await client.send(new PutCommand({ TableName: tableName, Item: {
    ...keys.reaction(householdId, item.listingId, buyer.userId), listingId: item.listingId, userId: buyer.userId,
    reaction: 'love', updatedAt: new Date(Date.now() - 8 * 86_400_000).toISOString(),
  } }));
  await agent(api.get(followUps)).expect(200, { items: [], followUps: [] });

  const nextDay = (days: number) => new Date(Date.now() + days * 86_400_000 - 25_200_000).toISOString().slice(0, 10);
  const offers = workspace + '/deals';
  const initial = { requestId: '00000000-0000-4000-8000-000000000001', propertyAddress: '100 Test Way, Tempe, AZ',
    offerPrice: 450_000, dates: { offer_expiration: nextDay(1) } };
  await agent(api.post(offers), outsider.cognitoSub).send(initial).expect(404);
  const { body: created } = await agent(api.post(offers)).send(initial).expect(200);
  expect(created).toMatchObject({ stage: 'make_offer', deal: { status: 'drafting', version: 1 } });
  await agent(api.post(offers)).send(initial).expect(200, created);
  await agent(api.get(today)).expect(200).expect(({ body }) => {
    expect(body.items).toMatchObject([{ kind: 'deadline', householdId, deadlineKind: 'offer_expiration', dueOn: nextDay(1) }]);
  });
  const currentOffer = offers + '/' + created.deal.dealId;
  await agent(api.patch(currentOffer)).send({ version: 1, task: { kind: 'inspection', completed: true } }).expect(409);
  await agent(api.patch(currentOffer)).send({ version: 1, status: 'submitted' }).expect(200);
  await agent(api.patch(currentOffer)).send({ version: 1, status: 'accepted' }).expect(409);
  await agent(api.patch(currentOffer)).send({ version: 2, status: 'accepted',
    dates: { inspection: nextDay(2), financing: nextDay(10), closing: nextDay(28) } }).expect(200).expect(({ body }) => {
    expect(body).toMatchObject({ stage: 'under_contract', deal: { status: 'accepted', version: 3 } });
  });
  await api.get(`/api/v1/buyer/households/${householdId}/deals`).auth(buyer.cognitoSub, { type: 'bearer' }).expect(200).expect(({ body }) => {
    expect(body).toMatchObject({ stage: 'under_contract', activeDeal: { status: 'accepted', offerPrice: 450_000 } });
  });
  await agent(api.get(today)).expect(200).expect(({ body }) => {
    expect(body.items).toMatchObject([{ kind: 'deadline', deadlineKind: 'inspection', dueOn: nextDay(2) }]);
    expect(body.items).toHaveLength(1);
  });
  const buyerDeals = `/api/v1/buyer/households/${householdId}/deals`;
  const complete = { version: 3, task: { kind: 'inspection', completed: true, owner: 'Realtor' } };
  await agent(api.patch(currentOffer), outsider.cognitoSub).send(complete).expect(404);
  await api.patch(currentOffer).auth(buyer.cognitoSub, { type: 'bearer' }).send(complete).expect(403);
  await agent(api.patch(currentOffer)).send(complete).expect(200).expect(({ body }) => {
    expect(body.deal).toMatchObject({ version: 4, taskProgress: {
      inspection: { owner: 'Realtor', completedAt: expect.any(String) },
    } });
  });
  await agent(api.patch(currentOffer)).send(complete).expect(409);
  await api.get(buyerDeals).auth(buyer.cognitoSub, { type: 'bearer' }).expect(200).expect(({ body }) => {
    expect(body.activeDeal).toMatchObject({ dates: { inspection: nextDay(2) }, taskProgress: {
      inspection: { owner: 'Realtor', completedAt: expect.any(String) },
    } });
  });
  await agent(api.get(today)).expect(200, { items: [] });
  await agent(api.patch(currentOffer)).send({ version: 4,
    dates: { inspection: nextDay(3), financing: nextDay(10), closing: nextDay(28) } }).expect(200);
  await agent(api.get(today)).expect(200, { items: [] });
  await agent(api.patch(currentOffer)).send({ version: 5, task: { kind: 'inspection', completed: false } })
    .expect(200).expect(({ body }) => {
      expect(body.deal.taskProgress).toEqual({ inspection: { owner: 'Realtor' } });
    });
  await agent(api.get(today)).expect(200).expect(({ body }) => {
    expect(body.items).toMatchObject([{ kind: 'deadline', deadlineKind: 'inspection', dueOn: nextDay(3) }]);
  });
  await agent(api.patch(currentOffer)).send({ version: 6, status: 'cancelled' }).expect(200).expect(({ body }) => {
    expect(body.stage).toBe('search_tour');
  });
  await agent(api.get(today)).expect(200, { items: [] });

});
