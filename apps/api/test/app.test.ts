import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { AppError } from '../src/utils/errors';
import { UserRecord, UserRepo } from '../src/repo/users';

const buyer: UserRecord = {
  userId: 'u1', cognitoSub: 'sub-1', email: 'maria@example.com', name: 'Maria',
  roles: ['BUYER'], status: 'active', createdAt: '2026-11-29T00:00:00Z',
};

function makeApp(opts: { user?: UserRecord | null; scope?: string; verifyThrows?: boolean } = {}) {
  const users: UserRepo = {
    findByCognitoSub: vi.fn(async () => (opts.user === null ? null : opts.user ?? buyer)),
    enablePortalRole: vi.fn(), createFromIdToken: vi.fn(),
  };
  const verify = vi.fn(async (token: string) => {
    if (opts.verifyThrows || token === 'bad') throw new Error('bad signature');
    return { sub: 'sub-1', email: 'maria@example.com', token_use: 'access', scope: opts.scope ?? 'openid email' };
  });
  return { app: createApp({ verify, users, version: 'test' }), users, verify };
}

describe('health', () => {
  it('is public and reports the version', async () => {
    const res = await request(makeApp().app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'healthy', version: 'test' });
  });
});

describe('authentication', () => {
  it('rejects a missing token with the spec error shape', async () => {
    const res = await request(makeApp().app).get('/api/v1/users/me');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: { message: 'No token provided', code: 'UNAUTHORIZED' } });
  });

  it('rejects a bad token', async () => {
    const res = await request(makeApp().app).get('/api/v1/users/me').set('Authorization', 'Bearer bad');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('resolves the user and defaults the active role', async () => {
    const { app, users } = makeApp();
    const res = await request(app).get('/api/v1/users/me').set('Authorization', 'Bearer ok');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ user: { userId: 'u1', roles: ['BUYER'] }, activeRole: 'BUYER' });
    expect(users.findByCognitoSub).toHaveBeenCalledWith('sub-1');
  });

  it('never creates users from an access token', async () => {
    const { app, users } = makeApp({ user: null });
    const res = await request(app).get('/api/v1/users/me').set('Authorization', 'Bearer ok');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('SIGNIN_INCOMPLETE');
    expect(users.createFromIdToken).not.toHaveBeenCalled();
  });

  it('refuses a role the user does not hold', async () => {
    const res = await request(makeApp().app).get('/api/v1/users/me')
      .set('Authorization', 'Bearer ok').set('X-Active-Role', 'ADMIN');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ROLE_NOT_HELD');
  });

  it('lets a multi-role user pick a persona', async () => {
    const res = await request(makeApp({ user: { ...buyer, roles: ['BUYER', 'REALTOR'] } }).app)
      .get('/api/v1/users/me').set('Authorization', 'Bearer ok').set('X-Active-Role', 'realtor');
    expect(res.body.activeRole).toBe('REALTOR');
  });

  it('blocks suspended accounts', async () => {
    const res = await request(makeApp({ user: { ...buyer, status: 'suspended' } }).app)
      .get('/api/v1/users/me').set('Authorization', 'Bearer ok');
    expect(res.status).toBe(403);
  });

  it('keeps extension tokens off non-capture endpoints', async () => {
    const res = await request(makeApp({ scope: 'truenorth/extension' }).app)
      .get('/api/v1/users/me').set('Authorization', 'Bearer ok');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EXTENSION_SCOPE');
  });

  it('passes AppErrors from the verifier through', async () => {
    const users: UserRepo = { findByCognitoSub: vi.fn(), enablePortalRole: vi.fn(), createFromIdToken: vi.fn() };
    const app = createApp({ verify: async () => { throw new AppError('Access token required', 401, 'UNAUTHORIZED'); }, users });
    const res = await request(app).get('/api/v1/users/me').set('Authorization', 'Bearer id-token');
    expect(res.body.error.message).toBe('Access token required');
  });
});

describe('journey template', () => {
  it('serves the default seven stages', async () => {
    const res = await request(makeApp().app).get('/api/v1/journey/template').set('Authorization', 'Bearer ok');
    expect(res.status).toBe(200);
    expect(res.body.stages).toHaveLength(7);
  });
});
