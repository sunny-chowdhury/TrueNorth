import assert from 'node:assert/strict';
import { buyerConsentVersion } from '@turnnorth/shared';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createDynamoHouseholdOnboardingRepo } from '../src/repo/householdOnboarding';
import { createDynamoHouseholdReadinessRepo } from '../src/repo/householdReadiness';
import { createDynamoListingActionsRepo } from '../src/repo/listingActions';
import { createDynamoUserRepo, type PortalRole } from '../src/repo/users';
import { createDynamoZillowFeedRepo } from '../src/repo/zillowFeed';
import { inMemoryDynamo } from './support/inMemoryDynamo';

async function setup() {
  const client = inMemoryDynamo();
  const tableName = 'tour-follow-up';
  let clock = new Date('2026-12-06T18:00:00.000Z');
  const options = { tableName, client, now: () => clock };
  const users = createDynamoUserRepo(options);
  const onboarding = createDynamoHouseholdOnboardingRepo(options);
  const readiness = createDynamoHouseholdReadinessRepo(options);
  const listingActions = createDynamoListingActionsRepo(options);
  const realtor = await users.createFromIdToken({ sub: 'realtor', email: 'realtor@example.test', initialRole: 'REALTOR' });
  const buyer = await users.createFromIdToken({ sub: 'buyer', email: 'buyer@example.test' });
  await users.createFromIdToken({ sub: 'outside-buyer', email: 'outside-buyer@example.test' });
  await users.createFromIdToken({ sub: 'outside-realtor', email: 'outside-realtor@example.test', initialRole: 'REALTOR' });
  const { token } = await onboarding.createInvite(realtor, { email: buyer.email });
  const { household } = await onboarding.acceptInvite(buyer, token);
  assert(household);
  const { householdId } = household;
  await onboarding.completeOnboarding(buyer, {
    consentVersion: buyerConsentVersion,
    consents: { terms: true, privacy: true, dataSharing: true },
    preferences: { locations: ['Tempe'] },
  });
  await readiness.record(realtor.userId, householdId, 'record_agreement');
  await readiness.record(realtor.userId, householdId, 'waive_preapproval');
  const feed = createDynamoZillowFeedRepo(options);
  const { item } = await feed.sendListing(realtor.userId, {
    householdId, url: 'https://www.zillow.com/homedetails/Tempe/12345_zpid/', propertyId: '12345', beds: 3, baths: 2, sqft: 1800,
  });
  const { listingId } = item;
  await listingActions.requestTour(buyer.userId, householdId, listingId, {});
  const api = request(createApp({
    users, verify: async (sub) => ({ sub }), listingActions,
  }));
  return {
    api, householdId, listingId,
    buyerPath: `/api/v1/households/${householdId}/feed/${listingId}/tour/feedback`,
    realtorPath: `/api/v1/realtor/tours/${householdId}/${listingId}`,
    as: (test: request.Test, role: PortalRole, sub = role.toLowerCase()) => test.auth(sub, { type: 'bearer' }).set('X-Active-Role', role),
    setClock: (time: string) => { clock = new Date(time); },
  };
}

it('shares a confirmed instant and allows only the paired parties to save follow-up after it', async () => {
  const { api, as, buyerPath, realtorPath, householdId, listingId, setClock } = await setup();
  const nextStepPath = realtorPath + '/next-step';
  const text = { text: 'Loved the natural light.' };
  const nextStep = { text: 'Review comparable homes this week.' };
  const response = { status: 'scheduled', response: 'Meet at the entrance.', scheduledAt: '2026-12-06T12:30:00-07:00' };
  await as(api.patch(realtorPath), 'REALTOR').send({
    ...response, scheduledAt: '2026-12-06T10:30:00-07:00',
  }).expect(400).expect(({ body }) => expect(body.error.code).toBe('TOUR_TIME_IN_PAST'));
  const { body: confirmed } = await as(api.patch(realtorPath), 'REALTOR').send(response).expect(200);
  expect(confirmed.tour.scheduledAt).toBe('2026-12-06T19:30:00.000Z');
  await as(api.patch(realtorPath), 'REALTOR').send(response).expect(200, confirmed);
  await as(api.put(buyerPath), 'BUYER').send(text).expect(409);
  await as(api.put(nextStepPath), 'REALTOR').send(nextStep).expect(409);

  setClock(confirmed.tour.scheduledAt);
  await as(api.put(buyerPath), 'BUYER', 'outside-buyer').send(text).expect(404);
  await as(api.put(nextStepPath), 'REALTOR', 'outside-realtor').send(nextStep).expect(404);
  await as(api.put(buyerPath), 'REALTOR').send(text).expect(403);
  await as(api.put(nextStepPath), 'BUYER').send(nextStep).expect(403);
  await as(api.put(buyerPath), 'BUYER').send({ text: ' '.repeat(4) }).expect(400);
  const { body: first } = await as(api.put(buyerPath), 'BUYER').send(text).expect(200);
  setClock('2026-12-06T20:00:00.000Z');
  await as(api.put(buyerPath), 'BUYER').send(text).expect(200, first);
  const { body: followedUp } = await as(api.put(nextStepPath), 'REALTOR').send(nextStep).expect(200);
  expect(followedUp.tour).toMatchObject({
    buyerFeedback: { ...text, updatedAt: confirmed.tour.scheduledAt },
    realtorNextStep: { ...nextStep, updatedAt: '2026-12-06T20:00:00.000Z' },
  });
  await as(api.get(`/api/v1/households/${householdId}/listing-actions`), 'BUYER').expect(200).expect(({ body }) => {
    expect(body.tours[listingId]).toMatchObject({ buyerFeedback: followedUp.tour.buyerFeedback });
    expect(body.tours[listingId]).not.toHaveProperty('realtorNextStep');
  });
  await as(api.put(buyerPath), 'BUYER').send({ text: 'I also liked the yard.' }).expect(200).expect(({ body }) => {
    expect(body.tour).not.toHaveProperty('realtorNextStep');
  });
  await as(api.get(`/api/v1/realtor/households/${householdId}/tours`), 'REALTOR').expect(200).expect(({ body }) => expect(body.tours[0].realtorNextStep).toEqual(followedUp.tour.realtorNextStep));
});

it('records a time on a legacy confirmation and preserves the existing reply and confirmation date', async () => {
  const { api, as, buyerPath, realtorPath, setClock } = await setup();
  const reply = { status: 'scheduled', response: '12:15 PM. Meet near the entrance.' };
  const { body: legacy } = await as(api.patch(realtorPath), 'REALTOR').send(reply).expect(200);
  expect(legacy.tour.scheduledAt).toBeUndefined();
  setClock('2026-12-06T21:00:00.000Z');
  await as(api.put(buyerPath), 'BUYER').send({ text: 'Great house.' }).expect(409);
  const scheduledAt = '2026-12-06T19:15:00.000Z';
  const { body: backfilled } = await as(api.patch(realtorPath), 'REALTOR').send({ ...reply, scheduledAt }).expect(200);
  expect(backfilled.tour).toMatchObject({ scheduledAt, response: reply.response, respondedAt: legacy.tour.respondedAt });
  await as(api.patch(realtorPath), 'REALTOR').send({ ...reply, scheduledAt }).expect(200, backfilled);
  await as(api.patch(realtorPath), 'REALTOR').send({ ...reply, scheduledAt: '2026-12-06T20:15:00.000Z' }).expect(409);
  await as(api.put(buyerPath), 'BUYER').send({ text: 'Great house.' }).expect(200);
});
