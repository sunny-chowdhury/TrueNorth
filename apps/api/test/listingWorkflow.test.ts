import assert from 'node:assert/strict';
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { buyerConsentVersion, keys } from '@truenorth/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createDynamoHouseholdOnboardingRepo } from '../src/repo/householdOnboarding';
import { createDynamoHouseholdReadinessRepo } from '../src/repo/householdReadiness';
import { createDynamoListingActionsRepo } from '../src/repo/listingActions';
import { createDynamoUserRepo, type PortalRole } from '../src/repo/users';
import { createDynamoZillowFeedRepo } from '../src/repo/zillowFeed';
import { inMemoryDynamo } from './support/inMemoryDynamo';

const tableName = 'listing-workflow-main';
const member = 'paired-person';
const otherBuyer = 'other-buyer';
const otherRealtor = 'other-realtor';
const listing = {
  url: 'https://www.zillow.com/homedetails/Test-Property/12345_zpid/',
  propertyId: '12345',
  beds: 3,
  baths: 2,
  sqft: 1600,
};

async function setup() {
  const client = inMemoryDynamo();
  const options = { tableName, client };
  const users = createDynamoUserRepo(options);
  const onboarding = createDynamoHouseholdOnboardingRepo(options);
  const realtor = await users.createFromIdToken({ sub: member, email: 'self@example.test', initialRole: 'REALTOR' });
  await users.createFromIdToken({ sub: otherBuyer, email: 'other-buyer@example.test' });
  await users.createFromIdToken({ sub: otherRealtor, email: 'other-realtor@example.test', initialRole: 'REALTOR' });
  const { token } = await onboarding.createInvite(realtor, { email: realtor.email, buyerName: 'Morgan' });
  const buyer = await users.enablePortalRole({ userId: realtor.userId, sub: realtor.cognitoSub, email: realtor.email, role: 'BUYER' });
  assert(buyer);
  const { household } = await onboarding.acceptInvite(buyer, token);
  assert(household);
  await onboarding.completeOnboarding(buyer, {
    consentVersion: buyerConsentVersion,
    consents: { terms: true, privacy: true, dataSharing: true },
    preferences: { locations: ['Tempe'] },
  });

  const api = request(createApp({
    users,
    verify: async (token) => ({
      sub: token === 'extension' ? member : token,
      scope: token === 'extension' ? 'truenorth/extension' : '',
    }),
    readiness: createDynamoHouseholdReadinessRepo(options),
    listingActions: createDynamoListingActionsRepo(options),
    zillowFeed: createDynamoZillowFeedRepo(options),
  }));
  function as(role: PortalRole, user = member) {
    return (test: request.Test) => test.set('X-Active-Role', role).auth(user, { type: 'bearer' });
  }
  const asBuyer = as('BUYER');
  const asRealtor = as('REALTOR');
  const householdId = household.householdId;
  const { body: sent } = await as('REALTOR', 'extension')(api.post('/api/v1/extension/listings'))
    .send({ ...listing, householdId }).expect(201);
  const { listingId } = sent.item as { listingId: string };
  const householdRoute = `/api/v1/households/${householdId}`;
  const feedRoute = `${householdRoute}/feed/${listingId}`;
  const actionsRoute = `${householdRoute}/listing-actions`;
  const readinessRoute = `/api/v1/realtor/households/${householdId}/readiness`;
  const realtorToursRoute = '/api/v1/realtor/tours';
  const responseRoute = `${realtorToursRoute}/${householdId}/${listingId}`;
  return {
    api, client, as, asBuyer, asRealtor, householdId, listingId, sent, householdRoute, feedRoute,
    actionsRoute, readinessRoute, realtorToursRoute, responseRoute,
  };
}

describe('sent listing and tour workflow', () => {
  it('persists and clears reactions, then carries a tour request across both portals of the same verified account', async () => {
    const { api, asBuyer, asRealtor, listingId, sent, feedRoute, actionsRoute, readinessRoute, realtorToursRoute, responseRoute } = await setup();
    const { body: feed } = await asBuyer(api.get('/api/v1/buyer/feed')).expect(200);
    expect(feed.items).toEqual([sent.item]);
    await asBuyer(api.get(actionsRoute)).expect(200).expect(({ body }) => {
      expect(body).toMatchObject({ gate: { allowed: false, reason: 'STAGE_TOO_EARLY' }, reactions: {}, tours: {} });
    });
    for (const reaction of ['love', 'maybe', 'pass', null]) {
      await asBuyer(api.put(`${feedRoute}/reaction`)).send({ reaction }).expect(200, { reaction });
      await asBuyer(api.get(actionsRoute)).expect(200).expect(({ body }) => {
        expect(body.reactions).toEqual(reaction ? { [listingId]: reaction } : {});
      });
    }

    const requestedTime = 'Saturday afternoon';
    await asBuyer(api.post(`${feedRoute}/tour`)).send({ requestedTime }).expect(409).expect(({ body }) => {
      expect(body.error.code).toBe('STAGE_TOO_EARLY');
    });
    await asRealtor(api.patch(readinessRoute)).send({ action: 'record_agreement' }).expect(200);
    await asBuyer(api.post(`${feedRoute}/tour`)).send({ requestedTime }).expect(409);
    await asRealtor(api.patch(readinessRoute)).send({ action: 'waive_preapproval' }).expect(200);
    await asBuyer(api.get(actionsRoute)).expect(200).expect(({ body }) => {
      expect(body.gate).toEqual({ allowed: true });
    });

    const requests = await Promise.all([
      asBuyer(api.post(`${feedRoute}/tour`)).send({ requestedTime }).expect(200),
      asBuyer(api.post(`${feedRoute}/tour`)).send({ requestedTime }).expect(200),
    ]);
    const [first, retry] = requests.map(({ body }) => body.tour);
    expect(first).toMatchObject({ status: 'requested', requestedTime, buyerName: 'Morgan', listing: sent.item });
    expect(retry).toEqual(first);
    await asRealtor(api.get(realtorToursRoute)).expect(200, { tours: [first] });

    const response = 'Saturday, 2 PM. Meet me out front.';
    const { body: confirmed } = await asRealtor(api.patch(responseRoute)).send({ status: 'scheduled', response }).expect(200);
    expect(confirmed.tour).toMatchObject({ ...first, status: 'scheduled', response });
    await asRealtor(api.patch(responseRoute)).send({ status: 'scheduled', response }).expect(200, confirmed);
    await asRealtor(api.patch(responseRoute)).send({ status: 'declined', response: 'No longer available.' }).expect(409);
    await asBuyer(api.get(actionsRoute)).expect(200).expect(({ body }) => {
      expect(body.tours).toEqual({ [listingId]: confirmed.tour });
    });
  });

  it('gates actions on a sent listing, an agreement, and the active authorized persona', async () => {
    const { api, client, as, asBuyer, asRealtor, householdId, sent, householdRoute, feedRoute, actionsRoute, readinessRoute, realtorToursRoute, responseRoute } = await setup();
    await api.get(actionsRoute).expect(401);
    await asRealtor(api.put(`${feedRoute}/reaction`)).send({ reaction: 'love' }).expect(403);
    await asBuyer(api.get(realtorToursRoute)).expect(403);
    await as('REALTOR', 'extension')(api.get(realtorToursRoute)).expect(403);
    await as('BUYER', otherBuyer)(api.get(actionsRoute)).expect(404);
    await as('BUYER', otherBuyer)(api.put(`${feedRoute}/reaction`)).send({ reaction: 'love' }).expect(404);
    await as('BUYER', otherBuyer)(api.post(`${feedRoute}/tour`)).send({}).expect(404);

    const draftId = 'a'.repeat(64);
    await client.send(new PutCommand({
      TableName: tableName,
      Item: { ...keys.feedItem(householdId, draftId), status: 'draft', snapshot: { kind: 'zillow', ...sent.item, listingId: draftId } },
    }));
    await asBuyer(api.put(`${householdRoute}/feed/${draftId}/reaction`)).send({ reaction: 'love' }).expect(404);

    // An imported or manually advanced journey still needs a recorded agreement.
    async function setStage(stage: string) {
      await client.send(new UpdateCommand({
        TableName: tableName,
        Key: keys.journey(householdId),
        UpdateExpression: 'SET #stage = :stage',
        ExpressionAttributeNames: { '#stage': 'stage' },
        ExpressionAttributeValues: { ':stage': stage },
      }));
    }
    await setStage('search_tour');
    await asBuyer(api.post(`${feedRoute}/tour`)).send({}).expect(409).expect(({ body }) => {
      expect(body.error.code).toBe('BUYER_AGREEMENT_REQUIRED');
    });
    await setStage('get_ready');
    await asRealtor(api.patch(readinessRoute)).send({ action: 'record_agreement' }).expect(200);
    await asRealtor(api.patch(readinessRoute)).send({ action: 'record_preapproval' }).expect(200);
    await asBuyer(api.post(`${householdRoute}/feed/${draftId}/tour`)).send({}).expect(404);
    await asBuyer(api.post(`${feedRoute}/tour`)).send({}).expect(200);
    await as('REALTOR', otherRealtor)(api.get(realtorToursRoute)).expect(200, { tours: [] });
    await as('REALTOR', otherRealtor)(api.patch(responseRoute)).send({ status: 'declined', response: 'No.' }).expect(404);
    await asBuyer(api.patch(responseRoute)).send({ status: 'declined', response: 'No.' }).expect(403);
  });
  it('records concurrent checklist updates and advances the journey exactly once', async () => {
    const { api, client, as, asBuyer, asRealtor, householdId, readinessRoute } = await setup();
    const buyerRoute = `/api/v1/buyer/households/${householdId}/readiness`;
    await asBuyer(api.get(buyerRoute)).expect(200).expect(({ body }) => {
      expect(body.readiness).toMatchObject({ stage: 'get_ready', buyerAgreement: null, preApproval: null, tourAllowed: false, canRecord: false });
    });
    await asBuyer(api.patch(readinessRoute)).send({ action: 'record_agreement' }).expect(403);
    await as('REALTOR', otherRealtor)(api.patch(readinessRoute)).send({ action: 'record_agreement' }).expect(404);
    await as('BUYER', otherBuyer)(api.get(buyerRoute)).expect(404);

    await Promise.all([
      asRealtor(api.patch(readinessRoute)).send({ action: 'waive_preapproval' }).expect(200),
      asRealtor(api.patch(readinessRoute)).send({ action: 'record_agreement' }).expect(200),
    ]);

    const readJourney = () => client.send(new GetCommand({ TableName: tableName, Key: keys.journey(householdId) }));
    const result = await readJourney();
    const enteredAt = result.Item?.enteredAt as string | undefined;
    assert(enteredAt);
    expect(result.Item).toMatchObject({
      stage: 'search_tour', readinessVersion: 2, lastTransitionTrigger: 'ready_to_tour',
      readiness: { buyerAgreement: { recordedBy: expect.any(String) }, preApproval: { status: 'waived' } },
    });
    const history = await client.send(new GetCommand({ TableName: tableName, Key: keys.stageEvent(householdId, enteredAt) }));
    expect(history.Item).toMatchObject({
      previousStage: 'get_ready', stage: 'search_tour', trigger: 'ready_to_tour', readiness: { preApproval: { status: 'waived' } },
    });

    await asRealtor(api.patch(readinessRoute)).send({ action: 'record_agreement' }).expect(200);
    expect((await readJourney()).Item?.readinessVersion).toBe(2);
    await asRealtor(api.patch(readinessRoute)).send({ action: 'record_preapproval' }).expect(200);
    await asRealtor(api.patch(readinessRoute)).send({ action: 'waive_preapproval' }).expect(200);
    expect((await readJourney()).Item).toMatchObject({
      enteredAt, stage: 'search_tour', readinessVersion: 3, readiness: { preApproval: { status: 'provided' } },
    });
    await asBuyer(api.get(buyerRoute)).expect(200).expect(({ body }) => {
      expect(body.readiness).toMatchObject({ stage: 'search_tour', tourAllowed: true, stageChangeReason: expect.any(String) });
      expect(body.readiness.buyerAgreement).not.toHaveProperty('recordedBy');
    });
  });

});
