import { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { keys, type Key } from '@truenorth/shared';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { createDynamoMessagingRepo, type MessagingActor, type MessagingRepo } from '../src/repo/messaging';
import type { UserRecord } from '../src/repo/users';

const main = 'main';
const messages = 'messages';
const householdId = 'h1';
const realtorId = 'r1';
const pairingId = 'p1';
const firmId = 'f1';
const threadId = 'hp_h1_p1';
const buyer: MessagingActor = { userId: 'buyer', role: 'BUYER' };
const other: MessagingActor = { userId: 'other', role: 'BUYER' };
const realtor: MessagingActor = { userId: 'realtor', role: 'REALTOR' };
const pairingKey = keys.pairing(householdId, realtorId, pairingId);
const messageKey = (id: string) => keys.message(threadId, id);

function fixture() {
  type Row = Key & Record<string, unknown>;
  const tables = new Map<string, Map<string, Row>>([[main, new Map()], [messages, new Map()]]);
  const rowId = ({ PK, SK }: Key) => `${PK}/${SK}`;
  const put = (table: string, row: Row) => { tables.get(table)!.set(rowId(row), row); };
  function get(table: string, key: Key) { return tables.get(table)!.get(rowId(key)); }
  function remove(table: string, key: Key) { tables.get(table)!.delete(rowId(key)); }
  const partition = { householdId, realtorId, pairingId, firmId, role: 'PRIMARY', status: 'active', permissions: { canMessage: true } };
  put(main, { ...pairingKey, ...keys.pairingByRealtor(realtorId, householdId, pairingId), ...partition });
  put(main, { ...keys.pairingState(householdId), primaryRealtorId: realtorId, firmId });
  put(main, { ...keys.activeLock(householdId, realtorId), pairingId });
  put(main, { ...keys.household(householdId), householdId, displayName: 'Buyer household' });
  put(main, { ...keys.member(householdId, buyer.userId), ...keys.memberByUser(buyer.userId, householdId), userId: buyer.userId });
  put(main, { ...keys.realtor(realtorId), ...keys.realtorByUser(realtor.userId, realtorId), userId: realtor.userId, firmId });
  put(main, { ...keys.user(buyer.userId), name: 'Maria' });
  put(main, { ...keys.user(realtor.userId), name: 'Dana' });

  const send = vi.fn(async (command: GetCommand | QueryCommand | TransactWriteCommand | UpdateCommand) => {
    if (command instanceof GetCommand) return { Item: get(command.input.TableName!, command.input.Key as Key) };
    if (command instanceof QueryCommand) {
      const { TableName, IndexName, ExpressionAttributeValues: values, Limit, ExclusiveStartKey, ScanIndexForward, Select } = command.input;
      const keys = IndexName ? ['GSI1PK', 'GSI1SK'] as const : ['PK', 'SK'] as const;
      const all = [...tables.get(TableName!)!.values()].filter((row) => row[keys[0]] === values![':pk']);
      const rows = all.filter((row) => {
        const key = String(row[keys[1]]);
        if (values![':sk']) return key.startsWith(String(values![':sk']));
        return key >= values![':first'] && key <= values![':last'];
      }).sort((a, b) => String(a[keys[1]]).localeCompare(String(b[keys[1]])));
      if (ScanIndexForward === false) rows.reverse();
      const start = ExclusiveStartKey ? rows.findIndex((row) => rowId(row) === rowId(ExclusiveStartKey as Key)) + 1 : 0;
      const page = rows.slice(start, Limit ? start + Limit : undefined);
      if (Select === 'COUNT') return { Count: page.filter((row) => row.senderId !== values![':user']).length };
      return { Items: page, LastEvaluatedKey: page.length && start + page.length < rows.length ? page.at(-1) : undefined };
    }
    if (command instanceof TransactWriteCommand) {
      const items = command.input.TransactItems!;
      const membershipChecks = items.filter((entry) => entry.ConditionCheck?.Key.SK === keys.member(householdId, buyer.userId).SK);
      const isBuyer = items.some((entry) => entry.Put?.Item.senderId === buyer.userId);
      expect(membershipChecks).toHaveLength(isBuyer ? 1 : 0);
      expect(items.some((entry) => entry.ConditionCheck?.Key.SK === pairingKey.SK)).toBe(true);
      for (const item of items) {
        if (item.Put) put(item.Put.TableName!, item.Put.Item as Row);
        if (item.Update) {
          const values = item.Update.ExpressionAttributeValues!;
          put(item.Update.TableName!, {
            ...(item.Update.Key as Key), participants: values[':participants'], realtorUserId: values[':realtorUser'], lastMessageId: values[':id'], lastMessageAt: values[':time'], preview: values[':preview'],
          });
        }
      }
      return {};
    }
    if (command instanceof UpdateCommand) {
      const key = command.input.Key as Key;
      const item = get(command.input.TableName!, key);
      const id = command.input.ExpressionAttributeValues![':id'];
      if (item?.lastReadMsgId && String(item.lastReadMsgId) >= id) {
        throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
      }
      put(command.input.TableName!, { ...key, lastReadMsgId: id });
      return {};
    }
    throw new Error('Unexpected database operation');
  });
  const repo = createDynamoMessagingRepo({ mainTable: main, messagesTable: messages, client: { send } as unknown as DynamoDBDocumentClient });
  return { repo, get, put, remove, partition, send };
}

describe('paired messaging', () => {
  it('derives a matching conversation from trusted records for each persona', async () => {
    const { repo, remove } = fixture();
    expect(await repo.listThreads(buyer)).toMatchObject([{ id: threadId, title: 'Dana', canSend: true, unreadCount: 0 }]);
    expect(await repo.listThreads(realtor)).toMatchObject([{ id: threadId, title: 'Buyer household', canSend: true }]);
    expect(await repo.listThreads(other)).toEqual([]);
    await expect(repo.listMessages(other, threadId, { limit: 25 })).rejects.toMatchObject({ statusCode: 404 });
    remove(main, keys.activeLock(householdId, realtorId));
    expect(await repo.listThreads(buyer)).toEqual([]);
  });

  it('persists text and unread counts, returns the same message on retry, and never moves the read pointer backward', async () => {
    const { repo, get, send } = fixture();
    const first = await repo.sendMessage(buyer, threadId, { clientMsgId: 'draft-1', text: 'Could we see this home on Saturday?' });
    const duplicate = await repo.sendMessage(buyer, threadId, { clientMsgId: 'draft-1', text: 'Could we see this home on Saturday?' });
    expect(duplicate).toEqual({ message: first.message, created: false });
    await expect(repo.sendMessage(buyer, threadId, { clientMsgId: 'draft-1', text: 'Different text' })).rejects.toMatchObject({ statusCode: 409 });
    const second = await repo.sendMessage(buyer, threadId, { clientMsgId: 'draft-2', text: 'Morning works best.' });
    expect(get(messages, messageKey(first.message.id))).toMatchObject({ text: first.message.text, senderId: buyer.userId });
    expect(send.mock.calls.filter(([command]) => command instanceof TransactWriteCommand)).toHaveLength(2);
    expect(await repo.listThreads(buyer)).toMatchObject([{ unreadCount: 0 }]);
    expect(await repo.listThreads(realtor)).toMatchObject([{ unreadCount: 2, lastMessagePreview: second.message.text }]);
    const newest = await repo.listMessages(realtor, threadId, { limit: 1 });
    expect(newest).toMatchObject({ messages: [{ id: second.message.id, isMine: false, senderName: 'Maria' }], nextCursor: second.message.id });
    expect(await repo.listMessages(realtor, threadId, { limit: 10, cursor: newest.nextCursor! })).toMatchObject({ messages: [{ id: first.message.id }] });
    await repo.markRead(realtor, threadId, second.message.id);
    await repo.markRead(realtor, threadId, first.message.id);
    expect(await repo.listThreads(realtor)).toMatchObject([{ unreadCount: 0 }]);
    expect(await repo.listMessages(buyer, threadId, { limit: 10 })).toMatchObject({ messages: [{ seen: true }, { seen: true }] });
    const reply = await repo.sendMessage(realtor, threadId, { clientMsgId: 'draft-1', text: 'Saturday at 10 works for me.' });
    expect(reply).toMatchObject({ created: true, message: { isMine: true } });
    expect(await repo.listThreads(buyer)).toMatchObject([{ unreadCount: 1, lastMessagePreview: reply.message.text }]);
  });

  it('retains participant history while disabling sends when a pairing is ended', async () => {
    const { repo, partition, put, remove } = fixture();
    const { message } = await repo.sendMessage(buyer, threadId, { clientMsgId: 'history', text: 'An earlier message' });
    put(main, { ...pairingKey, ...keys.pairingByRealtor(realtorId, householdId, pairingId), ...partition, status: 'ended' });
    remove(main, keys.activeLock(householdId, realtorId));
    expect(await repo.listThreads(buyer)).toMatchObject([{ canSend: false }]);
    expect(await repo.listMessages(realtor, threadId, { limit: 10 })).toMatchObject({ messages: [{ id: message.id }] });
    await expect(repo.sendMessage(buyer, threadId, { clientMsgId: 'new', text: 'Later message' })).rejects.toMatchObject({ statusCode: 409 });
    await expect(repo.markRead(other, threadId, message.id)).rejects.toMatchObject({ statusCode: 404 });
    remove(main, keys.realtor(realtorId));
    expect(await repo.listMessages(buyer, threadId, { limit: 10 })).toMatchObject({ messages: [{ id: message.id }] });
  });
});

describe('messaging HTTP contract', () => {
  const user: UserRecord = { userId: 'buyer', cognitoSub: 'sub', email: 'buyer@example.test', roles: ['BUYER', 'ADMIN'], status: 'active', createdAt: 'now' };
  const repository = () => ({ getThread: vi.fn(), listThreads: vi.fn(async () => []), listMessages: vi.fn(), sendMessage: vi.fn(), markRead: vi.fn() }) satisfies MessagingRepo;
  const appFor = (messaging: MessagingRepo, scope = '') => createApp({
    verify: async () => ({ sub: 'sub', scope }), users: { findByCognitoSub: async () => user, enablePortalRole: vi.fn(), createFromIdToken: vi.fn() }, messaging,
  });

  it('returns a private customer inbox and rejects extension and admin contexts', async () => {
    const repo = repository();
    const route = '/api/v1/threads';
    const headers = { Authorization: 'Bearer token' };
    const inbox = await request(appFor(repo)).get(route).set(headers);
    expect(inbox.status).toBe(200);
    expect(inbox.headers['cache-control']).toBe('private, no-store');
    expect(inbox.body).toEqual({ threads: [] });
    expect(repo.listThreads).toHaveBeenCalledWith(buyer);
    expect((await request(appFor(repo, 'truenorth/extension')).get(route).set(headers)).status).toBe(403);
    expect((await request(appFor(repo)).get(route).set({ ...headers, 'X-Active-Role': 'ADMIN' })).status).toBe(403);
  });

  it('rejects recipient injection, huge messages and invalid cursors before access resolution', async () => {
    const repo = repository();
    const route = '/api/v1/threads/hp_h1_p1/messages';
    const headers = { Authorization: 'Bearer token' };
    expect((await request(appFor(repo)).post(route).set(headers).send({ text: 'Hi', clientMsgId: 'draft', to: 'other' })).status).toBe(400);
    expect((await request(appFor(repo)).post(route).set(headers).send({ text: '😃'.repeat(2100), clientMsgId: 'draft' })).status).toBe(400);
    expect((await request(appFor(repo)).get(`${route}?cursor=other-thread`).set(headers)).status).toBe(400);
    expect(repo.sendMessage).not.toHaveBeenCalled();
    expect(repo.listMessages).not.toHaveBeenCalled();
  });
});
