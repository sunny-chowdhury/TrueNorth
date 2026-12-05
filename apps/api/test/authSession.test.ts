import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { UserRecord } from '../src/repo/users';

const origin = 'https://preview.example.test';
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
  const enableRealtor = vi.fn(async () => {
    if (!currentUser) return null;
    currentUser = { ...currentUser, roles: [...currentUser.roles, 'REALTOR'] };
    return currentUser;
  });
  const app = createApp({
    verify: async () => ({ sub: realtor.cognitoSub, token_use: 'access', client_id: 'web-client' }),
    users: { findByCognitoSub: async () => currentUser, createFromIdToken, enableRealtor },
    session: {
      origin, clientId: 'web-client', clientSecret: 'test-secret', domain: 'auth.example.test',
      issuer: 'https://issuer.example.test', request: provider, verifyIdentity,
    },
  });
  const post = (route: string) => request(app).post(`/api/v1/auth/${route}`)
    .set('Origin', origin).set('X-Requested-With', 'truenorth');
  return { post, provider, verifyIdentity, createFromIdToken, enableRealtor };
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
    const { post, enableRealtor, createFromIdToken } = setup(buyer);
    const before = await post('google').send({ ...login, intent: 'buyer' }).expect(200);
    expect(before.body.user.roles).toEqual(['BUYER']);
    expect(enableRealtor).not.toHaveBeenCalled();

    const response = await post('google').send(login).expect(200);
    expect(response.body.user).toMatchObject({ userId: buyer.userId, roles: ['BUYER', 'REALTOR'] });
    expect(enableRealtor).toHaveBeenCalledWith({
      userId: buyer.userId, sub: buyer.cognitoSub, email: buyer.email,
    });
    const refresh = await post('refresh').set('Cookie', `${cookieName}=rotated-token`).expect(200);
    expect(refresh.body.user.roles).toEqual(['BUYER', 'REALTOR']);
    await post('google').send(login).expect(200);
    expect(enableRealtor).toHaveBeenCalledTimes(1);
    expect(createFromIdToken).not.toHaveBeenCalled();
  });

  it('requires a matching verified identity and an active Buyer account to enable Realtor access', async () => {
    const buyer = { ...realtor, roles: ['BUYER'] } satisfies UserRecord;
    const { post, verifyIdentity, enableRealtor } = setup(buyer);
    verifyIdentity.mockResolvedValueOnce({ sub: realtor.cognitoSub, email: realtor.email, email_verified: true, nonce: 'wrong', token_use: 'id' });
    await post('google').send(login).expect(401);
    verifyIdentity.mockResolvedValueOnce({ sub: realtor.cognitoSub, email: 'another@example.test', email_verified: true, nonce, token_use: 'id' });
    await post('google').send(login).expect(403).expect(({ body }) => {
      expect(body.error.code).toBe('REALTOR_ACCESS_UNAVAILABLE');
    });
    expect(enableRealtor).not.toHaveBeenCalled();

    const suspended = setup({ ...buyer, status: 'suspended' });
    await suspended.post('google').send(login).expect(403);
    expect(suspended.enableRealtor).not.toHaveBeenCalled();
  });

  it('rejects a cross-origin POST and a callback URI supplied for another site', async () => {
    const { post, provider } = setup();
    await post('google').set('Origin', 'https://other.example.test').send(login).expect(403);
    await post('google').send({ ...login, redirectUri: 'https://other.example.test/auth/callback' }).expect(401);
    expect(provider).not.toHaveBeenCalled();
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
