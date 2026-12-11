import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand,
  type QueryCommandInput, type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { householdThreadId, keys, prefixes, type Key, type MessagePage, type MessageThread, type MessagingRole, type ThreadMessage, type ThreadParticipant } from '@turnnorth/shared';
import { decodeTime, ulid } from 'ulid';
import { ConflictError, NotFoundError } from '../utils/errors';
import { logger } from '../utils/logger';

const THREAD_ID = /^hp_([A-Za-z0-9-]{1,128})_([A-Za-z0-9-]{1,128})$/;
export const MESSAGE_ID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
export const isThreadId = (value: string) => THREAD_ID.test(value);

export interface MessagingActor { userId: string; role: MessagingRole }
export interface MessagingRepo {
  getThread(actor: MessagingActor, threadId: string): Promise<MessageThread>;
  listThreads(actor: MessagingActor, options?: { buyerReplySince: string }): Promise<MessageThread[]>;
  listMessages(actor: MessagingActor, threadId: string, options: { limit: number; cursor?: string }): Promise<MessagePage>;
  sendMessage(actor: MessagingActor, threadId: string, input: { text: string; clientMsgId: string }): Promise<{ message: ThreadMessage; created: boolean }>;
  markRead(actor: MessagingActor, threadId: string, lastReadMsgId: string): Promise<void>;
}

interface Pairing {
  householdId: string;
  pairingId: string;
  realtorId: string;
  firmId: string;
  role: string;
  status: string;
  permissions?: { canMessage?: boolean };
}
interface RealtorProfile { userId: string; firmId: string }
interface Member { userId: string }
interface HouseholdProfile { displayName?: string; onboardingStep?: string }
interface PairingState { firmId?: string; primaryRealtorId?: string }
interface ActiveLock { pairingId: string }
interface ThreadMetadata {
  participants: string[];
  realtorUserId?: string;
  lastMessageId: string;
  lastMessageAt: string;
  lastMessageSenderId?: string;
  lastMessageSenderRole?: MessagingRole;
  preview: string;
}
interface MessageRecord { messageId: string; senderId: string; senderRole?: MessagingRole; text: string; clientMsgId: string; createdAt: string }
interface ReadPointer { lastReadMsgId: string }
interface ThreadAccess {
  threadId: string;
  pairing: Pairing;
  householdName: string;
  realtorUserId: string;
  memberIds: string[];
  canSend: boolean;
  meta?: ThreadMetadata;
}

type Item = Record<string, unknown>;
type TransactionItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];
const threadIdFor = (pairing: Pairing) => householdThreadId(pairing.householdId, pairing.pairingId);
const isTransactionCanceled = (error: unknown) => error instanceof Error && error.name === 'TransactionCanceledException';
const isConditionalFailure = (error: unknown) => error instanceof Error && error.name === 'ConditionalCheckFailedException';

export function createDynamoMessagingRepo(opts: { mainTable: string; messagesTable: string; client?: DynamoDBDocumentClient }): MessagingRepo {
  const { mainTable, messagesTable } = opts;
  const db = opts.client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

  async function get<T>(table: string, key: Key): Promise<T | undefined> {
    const result = await db.send(new GetCommand({ TableName: table, Key: { ...key }, ConsistentRead: true }));
    return result.Item as T | undefined;
  }

  async function queryAll(input: QueryCommandInput) {
    const items: Item[] = [];
    let next: QueryCommandInput['ExclusiveStartKey'];
    do {
      const page = await db.send(new QueryCommand({ ...input, ExclusiveStartKey: next }));
      items.push(...(page.Items ?? []));
      next = page.LastEvaluatedKey;
    } while (next);
    return items;
  }

  async function byPrefix(pk: string, skPrefix: string, gsi = false) {
    return queryAll({
      TableName: mainTable,
      IndexName: gsi ? 'GSI1' : undefined,
      ConsistentRead: gsi ? undefined : true,
      KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :sk)',
      ExpressionAttributeNames: { '#pk': gsi ? 'GSI1PK' : 'PK', '#sk': gsi ? 'GSI1SK' : 'SK' },
      ExpressionAttributeValues: { ':pk': pk, ':sk': skPrefix },
    });
  }

  function pairingFromItem(item: Item) {
    const { householdId, pairingId, realtorId } = item;
    if (typeof householdId !== 'string' || typeof pairingId !== 'string' || typeof realtorId !== 'string') return undefined;
    const key = keys.pairing(householdId, realtorId, pairingId);
    return key.PK === item.PK && key.SK === item.SK ? item as unknown as Pairing : undefined;
  }

  async function householdPairings(householdId: string) {
    const records = await byPrefix(keys.household(householdId).PK, prefixes.pairings);
    return records.map(pairingFromItem).filter((pairing): pairing is Pairing => pairing !== undefined && pairing.householdId === householdId);
  }

  async function candidates(actor: MessagingActor): Promise<Pairing[]> {
    if (actor.role === 'BUYER') {
      const records = await byPrefix(keys.memberByUser(actor.userId, '').GSI1PK, prefixes.households, true);
      // The base key, not an attribute in an index projection, identifies the household membership.
      const householdIds = records.flatMap((record) => typeof record.PK === 'string' && record.PK.startsWith(prefixes.households) && record.SK === keys.member('', actor.userId).SK
        ? [record.PK.slice(prefixes.households.length)] : []);
      return (await Promise.all([...new Set(householdIds)].map(householdPairings))).flat();
    }
    const profiles = await byPrefix(keys.realtorByUser(actor.userId, '').GSI1PK, prefixes.realtors, true);
    const realtorIds = profiles.flatMap((record) => typeof record.PK === 'string' && record.PK.startsWith(prefixes.realtors) && record.SK === keys.realtor('').SK
      ? [record.PK.slice(prefixes.realtors.length)] : []);
    const records = (await Promise.all([...new Set(realtorIds)].map((realtorId) => byPrefix(keys.pairingByRealtor(realtorId, '', '').GSI1PK, prefixes.households, true)))).flat();
    return records.map(pairingFromItem).filter((pairing) => pairing !== undefined);
  }

  async function resolveAccess(actor: MessagingActor, candidate: Pairing): Promise<ThreadAccess | undefined> {
    const { householdId, realtorId, pairingId } = candidate;
    const threadId = threadIdFor(candidate);
    if (!isThreadId(threadId)) return undefined;
    // GSI rows nominate candidates only. Consistent reads govern every access decision.
    const [pairing, realtor, membership, state, active, meta, household] = await Promise.all([
      get<Pairing>(mainTable, keys.pairing(householdId, realtorId, pairingId)),
      get<RealtorProfile>(mainTable, keys.realtor(realtorId)),
      actor.role === 'BUYER' ? get<Member>(mainTable, keys.member(householdId, actor.userId)) : undefined,
      get<PairingState>(mainTable, keys.pairingState(householdId)),
      get<ActiveLock>(mainTable, keys.activeLock(householdId, realtorId)),
      get<ThreadMetadata>(messagesTable, keys.thread(threadId)),
      get<HouseholdProfile>(mainTable, keys.household(householdId)),
    ]);
    if (!pairing || pairing.householdId !== householdId || pairing.realtorId !== realtorId || pairing.pairingId !== pairingId || pairing.role !== 'PRIMARY') return undefined;
    if (!household || household.onboardingStep === 'pending' || !pairing.firmId) return undefined;
    if (actor.role === 'BUYER' ? membership?.userId !== actor.userId : realtor?.userId !== actor.userId || realtor.firmId !== pairing.firmId) return undefined;
    const canSend = pairing.status === 'active'
      && pairing.permissions?.canMessage === true
      && realtor?.firmId === pairing.firmId
      && state?.primaryRealtorId === realtorId
      && state.firmId === pairing.firmId
      && active?.pairingId === pairingId;
    const history = ['ended', 'paused'].includes(pairing.status) && meta?.participants.includes(actor.userId);
    if (!canSend && !history) return undefined;
    const realtorUserId = canSend ? realtor?.userId : meta?.realtorUserId ?? realtor?.userId;
    if (!realtorUserId) return undefined;

    const members = await byPrefix(keys.household(householdId).PK, prefixes.householdMembers);
    const householdMembers = members.flatMap((member) => typeof member.userId === 'string' && keys.member(householdId, member.userId).SK === member.SK ? [member.userId] : []);
    const memberIds = canSend ? householdMembers : householdMembers.filter((userId) => meta?.participants.includes(userId));
    if (actor.role === 'BUYER' && !memberIds.includes(actor.userId)) return undefined;
    return { threadId, pairing, householdName: household.displayName || 'Buyer household', realtorUserId, memberIds, canSend, meta };
  }

  async function requireAccess(actor: MessagingActor, threadId: string) {
    const match = THREAD_ID.exec(threadId);
    if (!match?.[1]) throw new NotFoundError('Thread');
    const pairing = (await householdPairings(match[1])).find((candidate) => threadIdFor(candidate) === threadId);
    const access = pairing && await resolveAccess(actor, pairing);
    if (!access) throw new NotFoundError('Thread');
    return access;
  }

  async function displayName(id: string, role: MessagingRole) {
    const user = await get<{ name?: string }>(mainTable, keys.user(id));
    return user?.name?.trim() || (role === 'BUYER' ? 'Buyer' : 'Realtor');
  }

  function participantIds(thread: ThreadAccess) {
    return [...new Set([...thread.memberIds, thread.realtorUserId])];
  }

  function participantActors(thread: ThreadAccess): MessagingActor[] {
    return [
      ...thread.memberIds.map((userId) => ({ userId, role: 'BUYER' as const })),
      { userId: thread.realtorUserId, role: 'REALTOR' },
    ];
  }

  function scopedRole(actor: MessagingActor, thread: ThreadAccess) {
    return thread.realtorUserId === actor.userId && thread.memberIds.includes(actor.userId) ? actor.role : undefined;
  }

  function readKey(actor: MessagingActor, thread: ThreadAccess) {
    return keys.threadRead(actor.userId, thread.threadId, scopedRole(actor, thread));
  }

  function dedupKey(actor: MessagingActor, thread: ThreadAccess, clientMsgId: string) {
    return keys.messageDedup(thread.threadId, actor.userId, clientMsgId, scopedRole(actor, thread));
  }

  function isOwnMessage(actor: MessagingActor, record: MessageRecord) {
    return actor.userId === record.senderId && (!record.senderRole || actor.role === record.senderRole);
  }

  async function participants(thread: ThreadAccess, names: Map<string, Promise<string>>): Promise<ThreadParticipant[]> {
    return Promise.all(participantActors(thread).map(async ({ userId, role }) => {
      const key = `${role}:${userId}`;
      let name = names.get(key);
      if (!name) {
        name = displayName(userId, role);
        names.set(key, name);
      }
      return { userId, name: await name, role };
    }));
  }

  async function unreadCount(actor: MessagingActor, thread: ThreadAccess) {
    if (!thread.meta) return 0;
    const read = await get<ReadPointer>(messagesTable, readKey(actor, thread));
    if (read && read.lastReadMsgId >= thread.meta.lastMessageId) return 0;
    const start = read ? `${keys.message(thread.threadId, read.lastReadMsgId).SK}~` : prefixes.messages;
    const role = scopedRole(actor, thread);
    let count = 0;
    let next: QueryCommandInput['ExclusiveStartKey'];
    do {
      const page = await db.send(new QueryCommand({
        TableName: messagesTable,
        ConsistentRead: true,
        KeyConditionExpression: 'PK = :pk AND SK BETWEEN :first AND :last',
        FilterExpression: role ? 'senderId <> :user OR senderRole <> :role' : 'senderId <> :user',
        ExpressionAttributeValues: { ':pk': keys.thread(thread.threadId).PK, ':first': start, ':last': keys.message(thread.threadId, thread.meta.lastMessageId).SK, ':user': actor.userId, ...(role && { ':role': role }) },
        Select: 'COUNT',
        ExclusiveStartKey: next,
      }));
      count += page.Count ?? 0;
      next = page.LastEvaluatedKey;
    } while (next);
    return count;
  }

  async function latestBuyerReply(thread: ThreadAccess, since: string) {
    if (!thread.canSend || !thread.meta || thread.meta.lastMessageAt < since) return false;
    let { lastMessageSenderId: senderId, lastMessageSenderRole: senderRole } = thread.meta;
    if (!senderId || !senderRole) {
      const message = await get<MessageRecord>(messagesTable, keys.message(thread.threadId, thread.meta.lastMessageId));
      senderId = message?.senderId;
      senderRole = message?.senderRole;
    }
    return Boolean(senderId && thread.memberIds.includes(senderId) && (senderRole === 'BUYER'
      || (!senderRole && senderId !== thread.realtorUserId)));
  }

  async function summarize(actor: MessagingActor, thread: ThreadAccess, names: Map<string, Promise<string>>, buyerReplySince?: string): Promise<MessageThread> {
    const reply = actor.role === 'REALTOR' && buyerReplySince
      ? latestBuyerReply(thread, buyerReplySince).catch(() => {
        logger.warn('Unable to read latest buyer reply for Realtor follow-up');
        return false;
      })
      : undefined;
    const [people, unread, latestReply] = await Promise.all([participants(thread, names), unreadCount(actor, thread), reply]);
    return {
      id: thread.threadId,
      title: actor.role === 'BUYER' ? people.find((participant) => participant.role === 'REALTOR')?.name ?? 'Your Realtor' : thread.householdName,
      householdName: thread.householdName,
      participants: people,
      unreadCount: unread,
      canSend: thread.canSend,
      lastMessageAt: thread.meta?.lastMessageAt,
      lastMessagePreview: thread.meta?.preview,
      ...(latestReply && { latestBuyerReply: true }),
    };
  }

  function publicMessage(actor: MessagingActor, record: MessageRecord, senderName: string, seen = false): ThreadMessage {
    return { id: record.messageId, text: record.text, createdAt: record.createdAt, senderName, isMine: isOwnMessage(actor, record), seen };
  }

  function requireWritable(thread: ThreadAccess) {
    if (!thread.canSend) throw new ConflictError('This thread is read-only');
  }

  function sendAccessConditions(actor: MessagingActor, thread: ThreadAccess): TransactionItem[] {
    const { householdId, realtorId, pairingId, firmId } = thread.pairing;
    const roleCondition = actor.role === 'BUYER' ? [{ ConditionCheck: {
      TableName: mainTable, Key: { ...keys.member(householdId, actor.userId) },
      ConditionExpression: 'userId = :user', ExpressionAttributeValues: { ':user': actor.userId },
    } }] : [];
    return [
      { ConditionCheck: {
        TableName: mainTable, Key: keys.household(householdId),
        ConditionExpression: 'attribute_exists(PK) AND (attribute_not_exists(onboardingStep) OR onboardingStep <> :pending)',
        ExpressionAttributeValues: { ':pending': 'pending' },
      } },
      { ConditionCheck: {
        TableName: mainTable, Key: { ...keys.pairing(householdId, realtorId, pairingId) },
        ConditionExpression: '#status = :active AND #role = :primary AND firmId = :firm AND #permissions.#canMessage = :allowed',
        ExpressionAttributeNames: { '#status': 'status', '#role': 'role', '#permissions': 'permissions', '#canMessage': 'canMessage' },
        ExpressionAttributeValues: { ':active': 'active', ':primary': 'PRIMARY', ':firm': firmId, ':allowed': true },
      } },
      { ConditionCheck: {
        TableName: mainTable, Key: { ...keys.pairingState(householdId) },
        ConditionExpression: 'primaryRealtorId = :realtor AND firmId = :firm',
        ExpressionAttributeValues: { ':realtor': realtorId, ':firm': firmId },
      } },
      { ConditionCheck: {
        TableName: mainTable, Key: { ...keys.activeLock(householdId, realtorId) },
        ConditionExpression: 'pairingId = :pairing', ExpressionAttributeValues: { ':pairing': pairingId },
      } },
      { ConditionCheck: {
        TableName: mainTable, Key: { ...keys.realtor(realtorId) },
        ConditionExpression: 'userId = :user AND firmId = :firm',
        ExpressionAttributeValues: { ':user': thread.realtorUserId, ':firm': firmId },
      } },
      ...roleCondition,
    ];
  }

  async function findDuplicate(actor: MessagingActor, thread: ThreadAccess, input: { text: string; clientMsgId: string }) {
    const marker = await get<{ messageId: string }>(messagesTable, dedupKey(actor, thread, input.clientMsgId));
    if (!marker) return undefined;
    const record = await get<MessageRecord>(messagesTable, keys.message(thread.threadId, marker.messageId));
    if (!record || !isOwnMessage(actor, record) || record.text !== input.text) throw new ConflictError('This message ID was already used');
    return { message: publicMessage(actor, record, await displayName(actor.userId, actor.role)), created: false };
  }

  return {
    async getThread(actor, threadId) {
      return summarize(actor, await requireAccess(actor, threadId), new Map());
    },
    async listThreads(actor, options) {
      const pairings = await candidates(actor);
      const unique = new Map(pairings.map((pairing) => [threadIdFor(pairing), pairing]));
      const threads = await Promise.all([...unique.values()].map((pairing) => resolveAccess(actor, pairing)));
      const names = new Map<string, Promise<string>>();
      const summaries = await Promise.all(threads.filter((thread) => thread !== undefined)
        .map((thread) => summarize(actor, thread, names, options?.buyerReplySince)));
      return summaries.sort((a, b) => (b.lastMessageAt ?? '').localeCompare(a.lastMessageAt ?? '') || a.title.localeCompare(b.title));
    },
    async listMessages(actor, threadId, { limit, cursor }) {
      const thread = await requireAccess(actor, threadId);
      if (!thread.meta) return { messages: [], nextCursor: null };
      const result = await db.send(new QueryCommand({
        TableName: messagesTable,
        ConsistentRead: true,
        KeyConditionExpression: 'PK = :pk AND SK BETWEEN :first AND :last',
        ExpressionAttributeValues: { ':pk': keys.thread(threadId).PK, ':first': prefixes.messages, ':last': keys.message(threadId, thread.meta.lastMessageId).SK },
        Limit: limit,
        ScanIndexForward: false,
        ExclusiveStartKey: cursor ? { ...keys.message(threadId, cursor) } : undefined,
      }));
      const records = (result.Items ?? []) as MessageRecord[];
      if (!records.length) return { messages: [], nextCursor: null };
      const [people, pointers] = await Promise.all([
        participants(thread, new Map()),
        Promise.all(participantActors(thread)
          .filter((participant) => participant.userId !== actor.userId || participant.role !== actor.role)
          .map((participant) => get<ReadPointer>(messagesTable, readKey(participant, thread)))),
      ]);
      const messages = records.map((record) => publicMessage(actor, record,
        people.find((person) => person.userId === record.senderId && (!record.senderRole || person.role === record.senderRole))?.name ?? 'Former participant',
        isOwnMessage(actor, record) && pointers.some((pointer) => pointer && pointer.lastReadMsgId >= record.messageId)));
      return { messages, nextCursor: result.LastEvaluatedKey ? records.at(-1)?.messageId ?? null : null };
    },
    async sendMessage(actor, threadId, input) {
      let thread = await requireAccess(actor, threadId);
      const duplicate = await findDuplicate(actor, thread, input);
      if (duplicate) return duplicate;
      requireWritable(thread);
      const senderName = await displayName(actor.userId, actor.role);
      for (let attempt = 0; attempt < 4; attempt++) {
        const now = Date.now();
        const timestamp = thread.meta ? Math.max(now, decodeTime(thread.meta.lastMessageId) + 1) : now;
        const messageId = ulid(timestamp);
        const record = { messageId, senderId: actor.userId, senderRole: actor.role, text: input.text, clientMsgId: input.clientMsgId, createdAt: new Date(timestamp).toISOString() };
        const preview = input.text.slice(0, 120);
        const { householdId } = thread.pairing;
        try {
          await db.send(new TransactWriteCommand({ TransactItems: [
            ...sendAccessConditions(actor, thread),
            { Put: { TableName: messagesTable, Item: { ...keys.message(threadId, messageId), ...record }, ConditionExpression: 'attribute_not_exists(SK)' } },
            { Put: { TableName: messagesTable, Item: { ...dedupKey(actor, thread, input.clientMsgId), messageId }, ConditionExpression: 'attribute_not_exists(SK)' } },
            { Put: { TableName: messagesTable, Item: { ...keys.threadByHousehold(householdId, threadId), threadId } } },
            { Update: {
              TableName: messagesTable,
              Key: { ...keys.thread(threadId) },
              UpdateExpression: 'SET householdId = :household, realtorUserId = :realtorUser, #type = :type, lastMessageId = :id, lastMessageAt = :time, lastMessageSenderId = :sender, lastMessageSenderRole = :senderRole, preview = :preview, participants = :participants',
              ConditionExpression: 'attribute_not_exists(lastMessageId) OR lastMessageId < :id',
              ExpressionAttributeNames: { '#type': 'type' },
              ExpressionAttributeValues: { ':household': householdId, ':realtorUser': thread.realtorUserId, ':type': 'BUYER_REALTOR', ':id': messageId,
                ':time': record.createdAt, ':sender': actor.userId, ':senderRole': actor.role, ':preview': preview, ':participants': participantIds(thread) },
            } },
          ] }));
          return { message: publicMessage(actor, record, senderName), created: true };
        } catch (error) {
          if (!isTransactionCanceled(error)) throw error;
          thread = await requireAccess(actor, threadId);
          const retried = await findDuplicate(actor, thread, input);
          if (retried) return retried;
          requireWritable(thread);
        }
      }
      throw new ConflictError('The conversation changed. Send your message again.');
    },
    async markRead(actor, threadId, lastReadMsgId) {
      const thread = await requireAccess(actor, threadId);
      const target = await get<MessageRecord>(messagesTable, keys.message(threadId, lastReadMsgId));
      if (!target) throw new NotFoundError('Message');
      try {
        await db.send(new UpdateCommand({
          TableName: messagesTable,
          Key: readKey(actor, thread),
          UpdateExpression: 'SET lastReadMsgId = :id, readAt = :time',
          ConditionExpression: 'attribute_not_exists(lastReadMsgId) OR lastReadMsgId < :id',
          ExpressionAttributeValues: { ':id': lastReadMsgId, ':time': new Date().toISOString() },
        }));
      } catch (error) {
        if (!isConditionalFailure(error)) throw error;
      }
    },
  };
}
