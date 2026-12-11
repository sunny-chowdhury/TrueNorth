import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@turnnorth/shared';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { UserRecord } from '../src/repo/users';
import { createDynamoZillowFeedRepo } from '../src/repo/zillowFeed';

const householdId = 'fixture-household';
const realtorId = 'fixture-realtor';
const firmId = 'fixture-firm';
const pairingId = 'fixture-pairing';
const capture = {
  householdId,
  url: 'https://www.zillow.com/homedetails/Example-Home/12345_zpid/?utm_source=sample#map',
  propertyId: '12345',
  beds: 3,
  baths: 2.5,
  sqft: 1725,
};

function setup({ active = true, canPin = true } = {}) {
  const rows = new Map<string, Record<string, unknown>>();
  const rowKey = (key: { PK?: unknown; SK?: unknown }) => JSON.stringify([key.PK, key.SK]);
  function put(key: { PK: string; SK: string }, fields: Record<string, unknown>) {
    rows.set(rowKey(key), { ...key, ...fields });
  }
  put(keys.realtor(realtorId), { ...keys.realtorByUser('agent', realtorId), userId: 'agent', firmId });
  put(keys.household(householdId), { displayName: 'Example Buyer' });
  put(keys.activeLock(householdId, realtorId), { pairingId });
  put(keys.pairing(householdId, realtorId, pairingId), {
    ...keys.pairingByRealtor(realtorId, householdId, pairingId),
    status: active ? 'active' : 'ended', firmId, permissions: { canPinListings: canPin },
  });
  put(keys.member(householdId, 'buyer'), { ...keys.memberByUser('buyer', householdId), userId: 'buyer' });
  // A stale membership index entry must never grant household access by itself.
  put({ PK: 'STALE', SK: 'INDEX' }, keys.memberByUser('other-buyer', householdId) as unknown as Record<string, unknown>);
  const client = { send: async (command: unknown) => {
    if (command instanceof GetCommand) return { Item: rows.get(rowKey(command.input.Key!)) };
    if (command instanceof QueryCommand) {
      const args = command.input.ExpressionAttributeValues!;
      const items = [...rows.values()].filter((row) => command.input.IndexName === 'GSI1'
        ? row.GSI1PK === args[':partition'] && typeof row.GSI1SK === 'string' && row.GSI1SK.startsWith(args[':prefix'])
        : row.GSI2PK === args[':sent']);
      return { Items: items };
    }
    if (command instanceof TransactWriteCommand) {
      const writes = command.input.TransactItems!;
      expect(writes.flatMap((write) => write.ConditionCheck?.Key ? [write.ConditionCheck.Key] : [])).toEqual([
        keys.household(householdId), keys.realtor(realtorId), keys.activeLock(householdId, realtorId), keys.pairing(householdId, realtorId, pairingId),
      ]);
      const item = writes.find((part) => part.Put)?.Put?.Item;
      if (!item) throw new Error('Expected feed item write');
      if (rows.has(rowKey(item))) {
        throw new TransactionCanceledException({ $metadata: {}, CancellationReasons: [{ Code: 'ConditionalCheckFailed' }], message: 'duplicate' });
      }
      rows.set(rowKey(item), item);
      return {};
    }
    throw new Error('Unexpected command');
  } } as unknown as DynamoDBDocumentClient;

  const app = createApp({
    verify: async (token) => ({ sub: token === 'extension' ? 'agent' : token, scope: ['extension', 'buyer-extension'].includes(token) ? 'truenorth/extension' : '' }),
    users: {
      findByCognitoSub: async (sub): Promise<UserRecord> => ({
        userId: sub, cognitoSub: sub, status: 'active', roles: [sub === 'agent' ? 'REALTOR' : 'BUYER'], email: `${sub}@example.test`, createdAt: '',
      }),
      enablePortalRole: async () => { throw new Error('No Realtor setup'); },
      createFromIdToken: async () => { throw new Error('No account provisioning'); },
    },
    zillowFeed: createDynamoZillowFeedRepo({ tableName: 'fixture-main', client }),
  });
  return { client: request(app), put, rows };
}

describe('Zillow capture and Buyer feed', () => {
  it('sends to a paired Buyer, deduplicates a retry, and excludes other Buyers', async () => {
    const { client, put } = setup();
    const options = await client.get('/api/v1/extension/buyers').auth('extension', { type: 'bearer' }).expect(200);
    expect(options.body).toEqual({ buyers: [{ householdId, displayName: 'Example Buyer' }] });
    const sent = await client.post('/api/v1/extension/listings').auth('extension', { type: 'bearer' }).send(capture).expect(201);
    expect(sent.body.alreadySent).toBe(false);
    expect(sent.body.item.url).toBe('https://www.zillow.com/homedetails/Example-Home/12345_zpid/');
    const retry = await client.post('/api/v1/extension/listings').auth('extension', { type: 'bearer' }).send(capture).expect(200);
    expect(retry.body).toEqual({ ...sent.body, alreadySent: true });
    put(keys.feedItem(householdId, 'draft'), { status: 'draft', snapshot: { kind: 'zillow', ...sent.body.item } });
    const feed = await client.get('/api/v1/buyer/feed').auth('buyer', { type: 'bearer' }).expect(200);
    expect(feed.body).toEqual({ items: [sent.body.item] });
    const other = await client.get('/api/v1/buyer/feed').auth('other-buyer', { type: 'bearer' }).expect(200);
    expect(other.body).toEqual({ items: [] });
  });

  it.each([{ active: false }, { canPin: false }])('rejects inactive or unpermitted pairings %o', async (pairing) => {
    const { client } = setup(pairing);
    const options = await client.get('/api/v1/extension/buyers').auth('extension', { type: 'bearer' }).expect(200);
    expect(options.body).toEqual({ buyers: [] });
    await client.post('/api/v1/extension/listings').auth('extension', { type: 'bearer' }).send(capture).expect(404);
  });

  it('limits extension endpoints to scoped Realtor sessions', async () => {
    const { client } = setup();
    await client.get('/api/v1/extension/buyers').auth('agent', { type: 'bearer' }).expect(403);
    await client.get('/api/v1/extension/buyers').auth('buyer-extension', { type: 'bearer' }).expect(403);
    await client.get('/api/v1/buyer/feed').auth('buyer-extension', { type: 'bearer' }).expect(403);
    await client.get('/api/v1/buyer/feed').auth('agent', { type: 'bearer' }).expect(403);
  });

  it('shares an address and approved photo from the web Realtor workspace', async () => {
    const { client } = setup();
    const { propertyId, ...details } = capture;
    const listing = { ...details, address: '123 Example Lane, Phoenix, AZ', photoUrl: 'https://photos.example.test/exterior.jpg' };
    const send = (token: string, body = listing) => client.post('/api/v1/realtor/listings').auth(token, { type: 'bearer' }).send(body);
    await send('extension').expect(403);
    await send('buyer').expect(403);
    await send('agent', { ...listing, photoUrl: 'https://photos.zillowstatic.com/example.jpg' }).expect(400);
    const sent = await send('agent').expect(201);
    expect(sent.body.item).toMatchObject({ propertyId, address: listing.address, photoUrl: listing.photoUrl });
    const retry = await send('agent').expect(200);
    expect(retry.body).toEqual({ item: sent.body.item, alreadySent: true });
    const feed = await client.get('/api/v1/buyer/feed').auth('buyer', { type: 'bearer' }).expect(200);
    expect(feed.body.items).toEqual([sent.body.item]);
    const wrongHousehold = await send('agent', { ...listing, householdId: 'unrelated-buyer' });
    expect(wrongHousehold.status).toBe(404);
  });

  it('rejects deceptive Zillow URLs and mismatched property IDs', async () => {
    const { client } = setup();
    await client.post('/api/v1/extension/listings').auth('extension', { type: 'bearer' }).send({ ...capture, url: capture.url.replace('www.zillow.com', 'www.zillow.com.example.test') }).expect(400);
    await client.post('/api/v1/extension/listings').auth('extension', { type: 'bearer' }).send({ ...capture, propertyId: '90000' }).expect(400);
  });
});
