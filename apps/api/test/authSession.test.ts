import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { UserRecord } from '../src/repo/users';

const origin = 'https://preview.example.test';
const alternateOrigin = 'https://turnnorth.example.test';
const nonce = 'n'.repeat(43);
const login = {
  code: 'authorization-code', redirectUri: `${origin}/auth/callback`, codeVerifier: 'a'.repeat(43), nonce,
  intent: 'realtor',
};
const realtor: UserRecord = {
  userId: 'realtor-id', cognitoSub: 'provider-subject', email: 'realtor@example.test',
  status: 'active', roles: ['REALTOR'], createdAt: '2026-11-29T00:00:00Z',
};
const providerTokens = { access_token: 'access-token', id_token: 'id-token', refresh_token: 'rotated-token', expires_in: 900 };
const cookieName = '__Secure-tn_rt';

function setup(existing: UserRecord | null = null) {
  const provider = vi.fn<typeof fetch>().mockImplementation(async (url) =>
    String(url).endsWith('/revoke') ? new Response(null, { status: 200 }) : Response.json(providerTokens));
  const verifyIdentity = vi.fn(async () => ({
    sub: realtor.cognitoSub, email: realtor.email, email_verified: true, nonce, token_use: 'id',
  }));
  let currentUser = existing;
  const createFromIdToken = vi.fn(async () => realtor);
  const enablePortalRole = vi.fn(async ({ role }: { role: 'BUYER' | 'REALTOR' }) => {
    if (!currentUser) return null;
    currentUser = { ...currentUser, roles: [...currentUser.roles, role] };
    return currentUser;
  });
  const app = createApp({
    verify: async () => ({ sub: realtor.cognitoSub, token_use: 'access', client_id: 'web-client' }),
    users: { findByCognitoSub: async () => currentUser, createFromIdToken, enablePortalRole },
    session: {
      origin, alternateOrigin, clientId: 'web-client', clientSecret: 'test-secret', domain: 'auth.example.test',
      issuer: 'https://issuer.example.test', request: provider, verifyIdentity,
    },
  });
  const post = (route: string) => request(app).post(`/api/v1/auth/${route}`)
    .set('Origin', origin).set('X-Requested-With', 'turnnorth');
  return { post, provider, verifyIdentity, createFromIdToken, enablePortalRole };
}

describe('web sign-in session', () => {
  it('exchanges a code, provisions the selected role and only includes the refresh token in a strict cookie', async () => {
    const { post, provider, createFromIdToken } = setup();
    const response = await post('google').send(login).expect(200);
    expect(response.body).toEqual({ user: { userId: realtor.userId, email: realtor.email, roles: ['REALTOR'] }, accessToken: 'access-token', expiresIn: 900 });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['set-cookie']?.[0]).toMatch(/__Secure-tn_rt=rotated-token.*Path=\/api\/v1\/auth.*HttpOnly; Secure; SameSite=Strict/);
    expect(createFromIdToken).toHaveBeenCalledWith(expect.objectContaining({ sub: realtor.cognitoSub, initialRole: 'REALTOR' }));
    expect(String(provider.mock.calls[0]?.[1]?.body)).toContain(`code_verifier=${login.codeVerifier}`);
  });

  it('adds Realtor access to the same verified Buyer identity and retains it across refreshes', async () => {
    const buyer = { ...realtor, roles: ['BUYER'] } satisfies UserRecord;
    const { post, enablePortalRole, createFromIdToken } = setup(buyer);
    const before = await post('google').send({ ...login, intent: 'buyer' }).expect(200);
    expect(before.body.user.roles).toEqual(['BUYER']);
    expect(enablePortalRole).not.toHaveBeenCalled();

    const response = await post('google').send(login).expect(200);
    expect(response.body.user).toMatchObject({ userId: buyer.userId, roles: ['BUYER', 'REALTOR'] });
    expect(enablePortalRole).toHaveBeenCalledWith({
      userId: buyer.userId, sub: buyer.cognitoSub, email: buyer.email, role: 'REALTOR',
    });
    const refresh = await post('refresh').set('Cookie', `${cookieName}=rotated-token`).expect(200);
    expect(refresh.body.user.roles).toEqual(['BUYER', 'REALTOR']);
    await post('google').send(login).expect(200);
    expect(enablePortalRole).toHaveBeenCalledTimes(1);
    expect(createFromIdToken).not.toHaveBeenCalled();
  });

  it('enables Buyer access on a Realtor account only after explicit Buyer sign-in', async () => {
    const { post, enablePortalRole } = setup(realtor);
    const generic = await post('google').send({ ...login, intent: undefined }).expect(200);
    expect(generic.body.user.roles).toEqual(['REALTOR']);
    expect(enablePortalRole).not.toHaveBeenCalled();
    const buyer = await post('google').send({ ...login, intent: 'buyer' }).expect(200);
    expect(buyer.body.user).toMatchObject({ userId: realtor.userId, roles: ['REALTOR', 'BUYER'] });
  });

  it('requires a matching verified identity and an active Buyer account to enable Realtor access', async () => {
    const buyer = { ...realtor, roles: ['BUYER'] } satisfies UserRecord;
    const { post, verifyIdentity, enablePortalRole } = setup(buyer);
    verifyIdentity.mockResolvedValueOnce({ sub: realtor.cognitoSub, email: realtor.email, email_verified: true, nonce: 'wrong', token_use: 'id' });
    await post('google').send(login).expect(401);
    verifyIdentity.mockResolvedValueOnce({ sub: realtor.cognitoSub, email: 'another@example.test', email_verified: true, nonce, token_use: 'id' });
    await post('google').send(login).expect(403).expect(({ body }) => {
      expect(body.error.code).toBe('PORTAL_ACCESS_UNAVAILABLE');
    });
    expect(enablePortalRole).not.toHaveBeenCalled();

    const suspended = setup({ ...buyer, status: 'suspended' });
    await suspended.post('google').send(login).expect(403);
    expect(suspended.enablePortalRole).not.toHaveBeenCalled();
  });

  it('rejects a cross-origin POST and a callback URI supplied for another site', async () => {
    const { post, provider } = setup();
    await post('google').set('Origin', 'https://other.example.test').send(login).expect(403);
    await post('google').send({ ...login, redirectUri: 'https://other.example.test/auth/callback' }).expect(401);
    expect(provider).not.toHaveBeenCalled();
  });

  it('accepts the configured alternate host with its own callback', async () => {
    const { post, provider } = setup();
    await post('google').set('Origin', alternateOrigin)
      .send({ ...login, redirectUri: `${alternateOrigin}/auth/callback` }).expect(200);
    await post('google').set('Origin', alternateOrigin).send(login).expect(401);
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('rotates the refresh cookie, then revokes and clears it at sign-out', async () => {
    const { post, provider } = setup(realtor);
    const refresh = await post('refresh').set('Cookie', `${cookieName}=first-token`).expect(200);
    expect(refresh.headers['set-cookie']?.[0]).toContain(`${cookieName}=rotated-token`);
    const logout = await post('logout').set('Cookie', `${cookieName}=rotated-token`).expect(204);
    expect(logout.headers['set-cookie']?.[0]).toContain(`${cookieName}=;`);
    expect(String(provider.mock.calls[1]?.[0])).toMatch(/\/oauth2\/revoke$/);
    expect(String(provider.mock.calls[1]?.[1]?.body)).toContain('token=rotated-token');
  });
});
