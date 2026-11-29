import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { handleMessage } from '../src/worker';

describe('api', () => {
  const app = createApp();

  it('serves the ALB health check', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'healthy', service: 'api' });
  });

  it('serves health under /api/v1 for CloudFront', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
  });

  it('rejects unauthenticated whoami', async () => {
    const res = await request(app).get('/api/v1/whoami');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('returns JSON 404s', async () => {
    const res = await request(app).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('worker', () => {
  it('acks unknown message types without throwing', async () => {
    await expect(handleMessage({ Body: JSON.stringify({ 'detail-type': 'x.unknown', detail: {} }) })).resolves.toBeUndefined();
  });
});
