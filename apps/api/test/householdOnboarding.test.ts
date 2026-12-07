import { buyerConsentVersion } from '@turnnorth/shared';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import type { HouseholdOnboardingRepo } from '../src/repo/householdOnboarding';
import type { UserRecord } from '../src/repo/users';
import type { InviteMailer } from '../src/services/inviteMailer';

const token = 't'.repeat(43);
const invite = {
  id: 'a'.repeat(32), email: 'buyer@example.test', buyerName: 'Morgan', status: 'pending' as const,
  createdAt: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-15T00:00:00.000Z',
};
const realtor: UserRecord = {
  userId: 'realtor', cognitoSub: 'realtor', email: 'agent@example.test', name: 'Dana', roles: ['REALTOR'], status: 'active', createdAt: '',
};
const buyer: UserRecord = {
  userId: 'buyer', cognitoSub: 'buyer', email: invite.email, roles: ['BUYER'], status: 'active', createdAt: '',
};

function setup(sendInvite?: InviteMailer) {
  const repo = {
    listInvites: vi.fn(async () => [invite]),
    createInvite: vi.fn(async () => ({ invite, token })),
    resendInvite: vi.fn(async () => ({ invite, token })),
    previewInvite: vi.fn(async () => ({ status: invite.status, realtorName: 'Dana' })),
    acceptInvite: vi.fn(async () => ({ household: null })),
    getHousehold: vi.fn(async () => ({ household: null })),
    completeOnboarding: vi.fn(async () => ({ household: null })),
    getInvitedHousehold: vi.fn(async () => ({ household: null })),
  } satisfies HouseholdOnboardingRepo;
  const app = createApp({
    verify: async (bearer) => bearer === 'extension' ? { sub: 'realtor', scope: 'truenorth/extension' } : { sub: bearer },
    users: { findByCognitoSub: async (sub) => sub === 'realtor' ? realtor : sub === 'buyer' ? buyer : null,
      enablePortalRole: vi.fn(), createFromIdToken: async () => { throw new Error('No account provisioning'); } },
    householdOnboarding: { repo, origin: 'https://turnnorth.example.test', sendInvite },
  });
  return { client: request(app), repo };
}

it('serves a minimal public invite preview with private response headers', async () => {
  const { client, repo } = setup();
  await client.get(`/api/v1/invites/${token}`).expect(200, { status: 'pending', realtorName: 'Dana' })
    .expect('Cache-Control', 'no-store').expect('Referrer-Policy', 'no-referrer');
  await client.get('/api/v1/invites/malformed').expect(404);
  expect(repo.previewInvite.mock.calls).toEqual([[token]]);
});

it('normalizes the Realtor invite request and shares the canonical URL even if delivery fails', async () => {
  const sendInvite = vi.fn(async () => { throw new Error('SES unavailable'); });
  const { client, repo } = setup(sendInvite);
  const path = '/api/v1/households/invites';
  const inviteUrl = `https://turnnorth.example.test/invite/${token}`;
  await client.post(path).auth('buyer', { type: 'bearer' }).send({ email: invite.email }).expect(403);
  await client.post(path).auth('extension', { type: 'bearer' }).send({ email: invite.email }).expect(403);
  await client.post(path).set('Host', 'elsewhere.example.test').auth('realtor', { type: 'bearer' })
    .send({ email: ' Buyer@Example.Test ', buyerName: ' Morgan ' }).expect(201, { invite, inviteUrl, delivery: 'failed' });
  expect(repo.createInvite.mock.calls).toEqual([[realtor, { email: invite.email, buyerName: invite.buyerName }]]);
  expect(sendInvite.mock.calls).toEqual([[{ to: invite.email, buyerName: invite.buyerName, realtorName: realtor.name, inviteUrl }]]);
  await client.get(path).auth('realtor', { type: 'bearer' }).expect(200, { invites: [invite] });
});

it('requires a Buyer bearer token and the current explicit consents', async () => {
  const { client, repo } = setup();
  const acceptPath = `/api/v1/invites/${token}/accept`;
  const onboardingPath = '/api/v1/buyer/household/onboarding';
  const input = {
    consentVersion: buyerConsentVersion,
    consents: { terms: true, privacy: true, dataSharing: true },
    preferences: { locations: ['Phoenix'] },
  };
  await client.post(acceptPath).expect(401);
  await client.post(acceptPath).auth('realtor', { type: 'bearer' }).expect(403);
  await client.post(acceptPath).auth('buyer', { type: 'bearer' }).expect(200, { household: null });
  expect(repo.acceptInvite.mock.calls).toEqual([[buyer, token]]);
  await client.patch(onboardingPath).auth('buyer', { type: 'bearer' }).send({ ...input, consentVersion: 'old' }).expect(400);
  await client.patch(onboardingPath).auth('buyer', { type: 'bearer' }).send({ ...input, consents: { ...input.consents, dataSharing: false } }).expect(400);
  await client.patch(onboardingPath).auth('buyer', { type: 'bearer' }).send(input).expect(200, { household: null });
  expect(repo.completeOnboarding.mock.calls).toEqual([[buyer, input]]);
});
