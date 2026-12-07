import assert from 'node:assert/strict';
import { buyerConsentVersion } from '@turnnorth/shared';
import { expect, it } from 'vitest';
import { createDynamoHouseholdOnboardingRepo } from '../src/repo/householdOnboarding';
import { createDynamoMessagingRepo } from '../src/repo/messaging';
import { createDynamoUserRepo } from '../src/repo/users';
import { createDynamoZillowFeedRepo } from '../src/repo/zillowFeed';
import { NotFoundError } from '../src/utils/errors';
import { inMemoryDynamo } from './support/inMemoryDynamo';

const mainTable = 'household-integration-main';
const messagesTable = 'household-integration-messages';

it('connects an invited household to messaging and listing delivery after onboarding', async () => {
  const client = inMemoryDynamo();
  const users = createDynamoUserRepo({ tableName: mainTable, client });
  const realtor = await users.createFromIdToken({ sub: 'dana', email: 'dana@example.test', name: 'Dana', initialRole: 'REALTOR' });
  const buyer = await users.createFromIdToken({ sub: 'maria', email: 'maria@example.test', name: 'Maria' });
  const otherRealtor = await users.createFromIdToken({ sub: 'other-realtor', email: 'agent@example.test', initialRole: 'REALTOR' });
  const otherBuyer = await users.createFromIdToken({ sub: 'other-buyer', email: 'buyer@example.test' });
  const onboarding = createDynamoHouseholdOnboardingRepo({ tableName: mainTable, client });
  const messaging = createDynamoMessagingRepo({ mainTable, messagesTable, client });
  const zillow = createDynamoZillowFeedRepo({ tableName: mainTable, client });
  const agentActor = { userId: realtor.userId, role: 'REALTOR' } as const;
  const buyerActor = { userId: buyer.userId, role: 'BUYER' } as const;
  const otherAgentActor = { userId: otherRealtor.userId, role: 'REALTOR' } as const;
  const otherBuyerActor = { userId: otherBuyer.userId, role: 'BUYER' } as const;
  const consents = { terms: true, privacy: true, dataSharing: true } as const;

  const { invite, token } = await onboarding.createInvite(realtor, { email: buyer.email, buyerName: 'Maria' });
  const { household } = await onboarding.acceptInvite(buyer, token);
  assert(household);
  expect(household).toMatchObject({ onboardingRequired: true, stage: 'get_started' });
  const capture = {
    householdId: household.householdId,
    url: 'https://www.zillow.com/homedetails/Example-Home/12345_zpid/',
    propertyId: '12345',
    beds: 3,
    baths: 2.5,
    sqft: 1725,
  };
  expect(await messaging.listThreads(agentActor)).toEqual([]);
  expect(await messaging.listThreads(buyerActor)).toEqual([]);
  expect(await zillow.listCaptureBuyers(realtor.userId)).toEqual([]);
  expect(await zillow.getBuyerFeed(buyer.userId)).toEqual([]);
  expect(await onboarding.getInvitedHousehold(realtor, invite.id)).toEqual({ household: null });
  await expect(zillow.sendListing(realtor.userId, capture)).rejects.toBeInstanceOf(NotFoundError);

  const completed = await onboarding.completeOnboarding(buyer, {
    consentVersion: buyerConsentVersion, consents, preferences: { locations: ['Phoenix'], budgetMax: 500000 },
  });
  expect(completed.household).toMatchObject({
    onboardingRequired: false,
    stage: 'get_ready',
    onboarding: { consents, preferences: { locations: ['Phoenix'], budgetMax: 500000 } },
  });
  expect(await onboarding.getInvitedHousehold(realtor, invite.id)).toMatchObject({
    household: {
      householdId: household.householdId,
      stage: 'get_ready',
      preferences: { locations: ['Phoenix'], budgetMax: 500000 },
    },
  });
  const otherInvite = await onboarding.createInvite(otherRealtor, { email: otherBuyer.email });
  const { household: otherHousehold } = await onboarding.acceptInvite(otherBuyer, otherInvite.token);
  assert(otherHousehold);
  await onboarding.completeOnboarding(otherBuyer, {
    consentVersion: buyerConsentVersion, consents, preferences: { locations: ['Tempe'] },
  });
  await expect(onboarding.getInvitedHousehold(otherRealtor, invite.id)).rejects.toMatchObject({ statusCode: 404 });

  const agentThreads = await messaging.listThreads(agentActor);
  const buyerThreads = await messaging.listThreads(buyerActor);
  expect(agentThreads).toHaveLength(1);
  expect(buyerThreads).toHaveLength(1);
  const threadId = agentThreads[0]!.id;
  expect(buyerThreads[0]).toMatchObject({ id: threadId, title: 'Dana', canSend: true });
  expect(agentThreads[0]).toMatchObject({ canSend: true });
  const otherThreads = await messaging.listThreads(otherAgentActor);
  expect(otherThreads).toHaveLength(1);
  expect(otherThreads[0]!.id).not.toBe(threadId);
  expect(await messaging.listThreads(otherBuyerActor)).toMatchObject([{ id: otherThreads[0]!.id }]);
  await expect(messaging.listMessages(otherAgentActor, threadId, { limit: 10 })).rejects.toBeInstanceOf(NotFoundError);
  await expect(messaging.listMessages(otherBuyerActor, threadId, { limit: 10 })).rejects.toBeInstanceOf(NotFoundError);
  await expect(messaging.sendMessage(otherAgentActor, threadId, {
    text: 'This message should be denied.',
    clientMsgId: 'denied-message',
  })).rejects.toBeInstanceOf(NotFoundError);
  const { message, created } = await messaging.sendMessage(agentActor, threadId, {
    text: 'I found a home in Phoenix for you.',
    clientMsgId: 'test-message',
  });
  expect(created).toBe(true);
  expect((await messaging.listMessages(buyerActor, threadId, { limit: 10 })).messages)
    .toMatchObject([{ id: message.id, text: message.text, isMine: false }]);

  expect(await zillow.listCaptureBuyers(realtor.userId)).toEqual([
    { householdId: household.householdId, displayName: expect.stringContaining('Maria') },
  ]);
  expect(await zillow.listCaptureBuyers(otherRealtor.userId))
    .toMatchObject([{ householdId: otherHousehold.householdId }]);
  await expect(zillow.sendListing(otherRealtor.userId, capture)).rejects.toBeInstanceOf(NotFoundError);
  const { item } = await zillow.sendListing(realtor.userId, capture);
  expect(await zillow.getBuyerFeed(buyer.userId)).toEqual([item]);
  expect(await zillow.getBuyerFeed(otherBuyer.userId)).toEqual([]);
});

it('expires and replaces invitation links and accepts the current link only once', async () => {
  const client = inMemoryDynamo();
  const users = createDynamoUserRepo({ tableName: mainTable, client });
  const realtor = await users.createFromIdToken({ sub: 'agent', email: 'agent@example.test', initialRole: 'REALTOR' });
  const buyer = await users.createFromIdToken({ sub: 'buyer', email: 'buyer@example.test' });
  const otherBuyer = await users.createFromIdToken({ sub: 'other', email: 'other@example.test' });
  let currentTime = new Date('2026-12-05T12:00:00Z');
  const onboarding = createDynamoHouseholdOnboardingRepo({ tableName: mainTable, client, now: () => currentTime });

  const first = await onboarding.createInvite(realtor, { email: buyer.email });
  expect(await onboarding.getHousehold(buyer)).toEqual({ household: null });
  await expect(onboarding.acceptInvite(otherBuyer, first.token)).rejects.toMatchObject({ code: 'INVITE_EMAIL_MISMATCH' });
  await expect(onboarding.resendInvite(realtor, first.invite.id)).rejects.toMatchObject({ code: 'INVITE_COOLDOWN' });

  currentTime = new Date(first.invite.expiresAt);
  expect(await onboarding.previewInvite(first.token)).toMatchObject({ status: 'expired' });
  await expect(onboarding.acceptInvite(buyer, first.token)).rejects.toMatchObject({ code: 'INVITE_EXPIRED' });

  const second = await onboarding.resendInvite(realtor, first.invite.id);
  expect(second.token).not.toBe(first.token);
  await expect(onboarding.acceptInvite(buyer, first.token)).rejects.toMatchObject({ code: 'INVITE_INVALID' });
  const [left, right] = await Promise.all([onboarding.acceptInvite(buyer, second.token), onboarding.acceptInvite(buyer, second.token)]);
  expect(left.household?.householdId).toBeTruthy();
  expect(left).toEqual(right);
  expect(await onboarding.listInvites(realtor)).toMatchObject([{ id: first.invite.id, status: 'accepted' }]);
  await expect(onboarding.resendInvite(realtor, first.invite.id)).rejects.toMatchObject({ code: 'INVITE_ACCEPTED' });
});

it('lets one verified account act as both sides of its own Household', async () => {
  const client = inMemoryDynamo();
  const users = createDynamoUserRepo({ tableName: mainTable, client });
  const realtor = await users.createFromIdToken({ sub: 'same-person', email: 'same@example.test', name: 'Morgan', initialRole: 'REALTOR' });
  const onboarding = createDynamoHouseholdOnboardingRepo({ tableName: mainTable, client });
  const messaging = createDynamoMessagingRepo({ mainTable, messagesTable, client });
  const zillow = createDynamoZillowFeedRepo({ tableName: mainTable, client });
  const { invite, token } = await onboarding.createInvite(realtor, { email: realtor.email });
  const actor = await users.enablePortalRole({
    userId: realtor.userId, sub: realtor.cognitoSub, email: realtor.email, role: 'BUYER',
  });
  assert(actor);
  expect(actor.roles).toEqual(['REALTOR', 'BUYER']);

  const { household } = await onboarding.acceptInvite(actor, token);
  assert(household);
  await onboarding.completeOnboarding(actor, {
    consentVersion: buyerConsentVersion,
    consents: { terms: true, privacy: true, dataSharing: true },
    preferences: { locations: ['Tempe'] },
  });
  expect(await onboarding.getInvitedHousehold(actor, invite.id)).toMatchObject({
    household: { householdId: household.householdId, preferences: { locations: ['Tempe'] } },
  });

  const agent = { userId: actor.userId, role: 'REALTOR' } as const;
  const buyer = { userId: actor.userId, role: 'BUYER' } as const;
  const [thread] = await messaging.listThreads(agent);
  assert(thread);
  expect(thread.participants).toMatchObject([{ userId: actor.userId, role: 'BUYER' }, { userId: actor.userId, role: 'REALTOR' }]);
  const outgoing = await messaging.sendMessage(agent, thread.id, { text: 'Take a look at this home.', clientMsgId: 'first-message' });
  expect(outgoing.message.isMine).toBe(true);
  expect(await messaging.listThreads(agent)).toMatchObject([{ unreadCount: 0 }]);
  expect(await messaging.listThreads(buyer)).toMatchObject([{ unreadCount: 1 }]);
  const incoming = await messaging.listMessages(buyer, thread.id, { limit: 10 });
  expect(incoming.messages).toMatchObject([{ id: outgoing.message.id, isMine: false }]);
  await messaging.markRead(buyer, thread.id, outgoing.message.id);
  expect(await messaging.listThreads(buyer)).toMatchObject([{ unreadCount: 0 }]);
  expect((await messaging.listMessages(agent, thread.id, { limit: 10 })).messages).toMatchObject([{ seen: true }]);
  const reply = await messaging.sendMessage(buyer, thread.id, { text: 'I like it.', clientMsgId: 'first-message' });
  expect(reply.created).toBe(true);
  expect(await messaging.listThreads(agent)).toMatchObject([{ unreadCount: 1 }]);
  expect(await messaging.listThreads(buyer)).toMatchObject([{ unreadCount: 0 }]);

  expect(await zillow.listCaptureBuyers(actor.userId)).toMatchObject([{ householdId: household.householdId }]);
  const capture = await zillow.sendListing(actor.userId, {
    householdId: household.householdId, propertyId: '12345', url: 'https://www.zillow.com/homedetails/Example/12345_zpid/',
    beds: 3, baths: 2, sqft: 1600,
  });
  expect(await zillow.getBuyerFeed(actor.userId)).toEqual([capture.item]);
});
