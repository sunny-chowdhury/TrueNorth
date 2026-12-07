import { randomBytes } from 'node:crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand, type QueryCommandOutput, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import { DEFAULT_TEMPLATE, keys, prefixes, PRIMARY_REALTOR_PERMISSIONS, sha256Hex, type BuyerHousehold, type BuyerInvitation, type BuyerOnboardingInput, type InvitationStatus, type InviteBuyerInput, type InvitedHousehold } from '@turnnorth/shared';
import { AppError } from '../utils/errors';
import type { UserRecord } from './users';

type TxItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];
type RecordKey = { PK: string; SK: string };
type Realtor = { realtorId: string; firmId: string; userId: string };
type Invite = Omit<BuyerInvitation, 'status'> & {
  status: 'pending' | 'accepted';
  tokenHash: string;
  expiresMs: number;
  sentAt: string;
  realtorName: string;
  realtor: Realtor;
  acceptedBy?: string;
  householdId?: string;
};
const HOUR_MS = 3_600_000;
const INVITE_LIFETIME_MS = 14 * 24 * HOUR_MS;
const INVITES_PER_HOUR = 30;
const RESEND_DELAY_MS = 60_000;
const previewError = () => new AppError('This invitation link is invalid. Ask your Realtor for a new one.', 404, 'INVITE_INVALID');
const alreadyPaired = () => new AppError('Your account already has a Buyer Household.', 409, 'BUYER_ALREADY_PAIRED');
const cooldown = () => new AppError('Wait a minute before sending another invitation to this email.', 429, 'INVITE_COOLDOWN');
const inviteLimit = () => new AppError('You’ve reached your invitation limit. Try again next hour.', 429, 'INVITE_LIMIT');
const conditional = (error: unknown) => error instanceof Error && (error.name === 'TransactionCanceledException' || error.name === 'TransactionConflictException');
const newToken = () => randomBytes(32).toString('base64url');
const acceptedError = () => new AppError('This invitation has already been accepted.', 409, 'INVITE_ACCEPTED');
const terms = (input: BuyerOnboardingInput) => ({ ...input.consents, version: input.consentVersion });

export function createDynamoHouseholdOnboardingRepo(options: { tableName: string; client?: DynamoDBDocumentClient; now?: () => Date }) {
  const { tableName } = options;
  const now = options.now ?? (() => new Date());
  const db = options.client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

  async function get<T>(key: RecordKey): Promise<T | undefined> {
    const result = await db.send(new GetCommand({ TableName: tableName, Key: key, ConsistentRead: true }));
    return result.Item as T | undefined;
  }

  function insert(key: RecordKey, fields: Record<string, unknown>): TxItem {
    return { Put: { TableName: tableName, Item: { ...key, ...fields }, ConditionExpression: 'attribute_not_exists(PK)' } };
  }

  async function indexedByUser(userId: string, prefix: string) {
    const { Items, LastEvaluatedKey } = await db.send(new QueryCommand({
      TableName: tableName, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :user AND begins_with(GSI1SK, :prefix)',
      ExpressionAttributeValues: { ':user': keys.memberByUser(userId, '').GSI1PK, ':prefix': prefix }, Limit: 2,
    }));
    if (LastEvaluatedKey || (Items?.length ?? 0) > 1) throw new AppError('This account has more than one workspace. Contact support.', 409, 'MULTIPLE_WORKSPACES');
    return Items?.[0];
  }

  async function ensureRealtor(user: UserRecord): Promise<Realtor> {
    const realtorId = `realtor-${sha256Hex(user.userId).slice(0, 24)}`;
    const deterministic = await get<Realtor>(keys.realtor(realtorId));
    if (deterministic?.userId === user.userId) return deterministic;
    const existing = await indexedByUser(user.userId, prefixes.realtors);
    if (existing) {
      const profile = await get<Realtor>({ PK: existing.PK, SK: existing.SK });
      if (profile?.userId !== user.userId || typeof profile.firmId !== 'string' || typeof profile.realtorId !== 'string') {
        throw new AppError('Your Realtor profile could not be verified.', 409, 'REALTOR_PROFILE_INVALID');
      }
      return profile;
    }
    const firmId = `firm-${sha256Hex(user.userId).slice(0, 24)}`;
    const realtor = { realtorId, firmId, userId: user.userId };
    try {
      await db.send(new TransactWriteCommand({ TransactItems: [
        insert(keys.firm(firmId), { firmId, name: user.name?.trim() || 'Independent Realtor', ownerIds: [user.userId] }),
        insert(keys.firmMember(firmId, user.userId), { ...keys.firmMemberByUser(user.userId, firmId), userId: user.userId, firmId, firmRole: 'OWNER' }),
        insert(keys.realtor(realtorId), { ...keys.realtorByUser(user.userId, realtorId), ...realtor, verified: false }),
      ] }));
    } catch (error) {
      if (!conditional(error)) throw error;
      const current = await get<Realtor>(keys.realtor(realtorId));
      if (current?.userId === user.userId) return current;
      throw error;
    }
    return realtor;
  }

  function statusOf(record: Invite, timestamp = now().getTime()): InvitationStatus {
    return record.status === 'accepted' ? 'accepted' : record.expiresMs <= timestamp ? 'expired' : 'pending';
  }

  function inviteDto(record: Invite): BuyerInvitation {
    const { id, email, buyerName, createdAt, expiresAt } = record;
    return { id, email, buyerName, createdAt, expiresAt, status: statusOf(record) };
  }

  function hourlyLimit(userId: string, timestamp: number): TxItem {
    return { Update: { TableName: tableName, Key: keys.realtorInviteLimit(userId, new Date(timestamp).toISOString().slice(0, 13)),
      UpdateExpression: 'SET expiresAt = :expiry ADD sendCount :one',
      ConditionExpression: 'attribute_not_exists(sendCount) OR sendCount < :limit',
      ExpressionAttributeValues: { ':expiry': Math.floor((timestamp + 2 * HOUR_MS) / 1000), ':one': 1, ':limit': INVITES_PER_HOUR },
    } };
  }

  async function saveInvite(user: UserRecord, input: InviteBuyerInput, previous?: Invite) {
    const timestamp = now();
    const timestampMs = timestamp.getTime();
    const realtor = previous?.realtor ?? await ensureRealtor(user);
    const id = previous?.id ?? sha256Hex(input.email).slice(0, 32);
    const token = newToken();
    const tokenHash = sha256Hex(token);
    const expiresMs = timestampMs + INVITE_LIFETIME_MS;
    const record: Invite = { id, email: input.email, buyerName: input.buyerName, status: 'pending', tokenHash, expiresMs,
      expiresAt: new Date(expiresMs).toISOString(), createdAt: previous?.createdAt ?? timestamp.toISOString(), sentAt: timestamp.toISOString(),
      realtorName: user.name?.trim() || 'Your Realtor', realtor };
    const ownerKey = keys.realtorInvite(user.userId, id);
    const base = { ...ownerKey, ...record };
    const ownerWrite: TxItem = previous ? { Put: { TableName: tableName, Item: base,
      ConditionExpression: 'tokenHash = :old AND #status = :pending', ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: { ':old': previous.tokenHash, ':pending': 'pending' },
    } } : insert(ownerKey, { ...record });
    try {
      await db.send(new TransactWriteCommand({ TransactItems: [ownerWrite,
        insert(keys.invite(tokenHash), { inviteId: id, realtorUserId: user.userId, expiresAt: Math.floor((expiresMs + HOUR_MS) / 1000) }),
        hourlyLimit(user.userId, timestampMs),
      ] }));
    } catch (error) {
      if (!conditional(error)) throw error;
      const current = await get<Invite>(ownerKey);
      if (current?.status === 'accepted') throw acceptedError();
      if (!previous && current) throw new AppError('An invitation already exists for this email. You can resend it.', 409, 'INVITE_EXISTS');
      if (previous && current?.tokenHash !== previous.tokenHash) throw cooldown();
      const reasons = (error as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
      if (reasons?.[2]?.Code === 'ConditionalCheckFailed') throw inviteLimit();
      throw error;
    }
    return { invite: inviteDto(record), token };
  }

  async function inviteByToken(token: string) {
    const hash = sha256Hex(token);
    const pointer = await get<{ inviteId: string; realtorUserId: string }>(keys.invite(hash));
    if (!pointer) throw previewError();
    const ownerKey = keys.realtorInvite(pointer.realtorUserId, pointer.inviteId);
    const record = await get<Invite>(ownerKey);
    if (!record || record.tokenHash !== hash) throw previewError();
    return { record, ownerKey };
  }

  async function getHousehold(buyer: UserRecord): Promise<{ household: BuyerHousehold | null }> {
    const link = await get<{ householdId: string }>(keys.buyerHousehold(buyer.userId));
    const indexed = link ? undefined : await indexedByUser(buyer.userId, prefixes.households);
    const householdId = link?.householdId ?? (typeof indexed?.PK === 'string' ? indexed.PK.slice(prefixes.households.length) : undefined);
    if (!householdId || indexed && indexed.SK !== keys.member(householdId, buyer.userId).SK) return { household: null };
    const [profile, member, state, journey, saved] = await Promise.all([
      get<{ displayName: string; onboardingStep?: string; realtorName?: string }>(keys.household(householdId)),
      get<{ userId: string }>(keys.member(householdId, buyer.userId)),
      get<{ primaryRealtorId: string }>(keys.pairingState(householdId)),
      get<{ stage: BuyerHousehold['stage'] }>(keys.journey(householdId)),
      get<BuyerHousehold['onboarding']>(keys.prefsCurrent(householdId)),
    ]);
    if (!profile || member?.userId !== buyer.userId) return { household: null };
    const realtor = !profile.realtorName && state?.primaryRealtorId ? await get<Realtor>(keys.realtor(state.primaryRealtorId)) : undefined;
    const realtorUser = realtor ? await get<UserRecord>(keys.user(realtor.userId)) : undefined;
    const onboarding = saved?.completedAt ? { consents: saved.consents, preferences: saved.preferences, completedAt: saved.completedAt } : null;
    return { household: { householdId, displayName: profile.displayName || 'Buyer household', realtorName: profile.realtorName || realtorUser?.name || 'Your Realtor',
      onboardingRequired: profile.onboardingStep === 'pending', stage: journey?.stage ?? null, onboarding } };
  }

  async function acceptInvite(buyer: UserRecord, token: string) {
    const { record, ownerKey } = await inviteByToken(token);
    if (buyer.email.trim().toLowerCase() !== record.email) {
      throw new AppError('Sign in with the Google account this invitation was sent to.', 403, 'INVITE_EMAIL_MISMATCH');
    }
    const existing = await getHousehold(buyer);
    if (record.status === 'accepted') {
      if (record.acceptedBy === buyer.userId && existing.household?.householdId === record.householdId) return existing;
      throw acceptedError();
    }
    const timestamp = now();
    if (statusOf(record, timestamp.getTime()) === 'expired') throw new AppError('This invitation has expired. Ask your Realtor to resend it.', 410, 'INVITE_EXPIRED');
    if (existing.household) throw alreadyPaired();
    const householdId = `hh-${sha256Hex(buyer.userId).slice(0, 24)}`;
    const pairingId = randomBytes(16).toString('hex');
    const { realtorId, firmId, userId: realtorUserId } = record.realtor;
    const joinedAt = timestamp.toISOString();
    const member = { userId: buyer.userId, memberRole: 'OWNER', canSign: true };
    const selfInvite = realtorUserId === buyer.userId;
    const accountCheck: TxItem = { ConditionCheck: {
      TableName: tableName, Key: keys.user(buyer.userId),
      ConditionExpression: '#status = :active AND #email = :email AND contains(#roles, :buyerRole)' +
        (selfInvite ? ' AND contains(#roles, :realtorRole)' : ''),
      ExpressionAttributeNames: { '#status': 'status', '#email': 'email', '#roles': 'roles' },
      ExpressionAttributeValues: {
        ':active': 'active', ':email': record.email, ':buyerRole': 'BUYER',
        ...(selfInvite && { ':realtorRole': 'REALTOR' }),
      },
    } };
    const realtorCheck: TxItem = { ConditionCheck: {
      TableName: tableName, Key: keys.user(realtorUserId), ConditionExpression: '#status = :active AND contains(#roles, :role)',
      ExpressionAttributeNames: { '#status': 'status', '#roles': 'roles' },
      ExpressionAttributeValues: { ':active': 'active', ':role': 'REALTOR' },
    } };
    // DynamoDB allows one action per item. A self-invite checks both roles on the same account.
    const accountChecks = selfInvite ? [accountCheck] : [accountCheck, realtorCheck];
    try {
      await db.send(new TransactWriteCommand({ TransactItems: [
        { Update: { TableName: tableName, Key: ownerKey,
          UpdateExpression: 'SET #status = :accepted, acceptedBy = :buyer, acceptedAt = :now, householdId = :household',
          ConditionExpression: '#status = :pending AND tokenHash = :token AND expiresMs > :timestamp',
          ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':accepted': 'accepted', ':pending': 'pending',
            ':buyer': buyer.userId, ':household': householdId, ':now': joinedAt, ':token': record.tokenHash, ':timestamp': timestamp.getTime() },
        } },
        { ConditionCheck: { TableName: tableName, Key: keys.realtor(realtorId), ConditionExpression: 'userId = :user AND firmId = :firm',
          ExpressionAttributeValues: { ':user': realtorUserId, ':firm': firmId } } },
        ...accountChecks,
        insert(keys.buyerHousehold(buyer.userId), { householdId }),
        insert(keys.household(householdId), { ...keys.householdByFirm(firmId, householdId), householdId, firmId,
          displayName: record.buyerName || buyer.name?.trim() || 'Buyer household', realtorName: record.realtorName,
          timezone: 'America/Phoenix', createdBy: realtorUserId, members: [member], onboardingStep: 'pending' }),
        insert(keys.member(householdId, buyer.userId), { ...keys.memberByUser(buyer.userId, householdId), ...member, joinedAt }),
        insert(keys.pairing(householdId, realtorId, pairingId), { ...keys.pairingByRealtor(realtorId, householdId, pairingId), householdId, realtorId,
          firmId, pairingId, role: 'PRIMARY', status: 'active', permissions: PRIMARY_REALTOR_PERMISSIONS, createdAt: joinedAt, acceptedAt: joinedAt }),
        insert(keys.activeLock(householdId, realtorId), { pairingId }),
        insert(keys.pairingState(householdId), { activeCount: 1, firmId, primaryRealtorId: realtorId }),
        insert(keys.journey(householdId), { ...keys.journeyByRealtor(realtorId, 1, joinedAt, householdId), stage: 'get_started', enteredAt: joinedAt, templateId: DEFAULT_TEMPLATE.id }),
      ] }));
    } catch (error) {
      if (!conditional(error)) throw error;
      const fresh = await inviteByToken(token);
      const current = await getHousehold(buyer);
      if (fresh.record.acceptedBy === buyer.userId && current.household?.householdId === fresh.record.householdId) return current;
      if (fresh.record.status === 'accepted') throw acceptedError();
      if (current.household) throw alreadyPaired();
      if (statusOf(fresh.record) === 'expired') throw new AppError('This invitation has expired. Ask your Realtor to resend it.', 410, 'INVITE_EXPIRED');
      const reasons = (error as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
      if (reasons?.slice(1, 2 + accountChecks.length).some((reason) => reason.Code === 'ConditionalCheckFailed')) throw previewError();
      throw error;
    }
    return getHousehold(buyer);
  }

  async function completeOnboarding(buyer: UserRecord, input: BuyerOnboardingInput) {
    const { household } = await getHousehold(buyer);
    if (!household) throw new AppError('Accept an invitation before completing setup.', 404, 'HOUSEHOLD_REQUIRED');
    if (!household.onboardingRequired) return { household };
    const { householdId } = household;
    const completedAt = now().toISOString();
    const state = await get<{ primaryRealtorId: string }>(keys.pairingState(householdId));
    if (!state?.primaryRealtorId) throw new AppError('Your Realtor pairing has changed. Contact your Realtor.', 409, 'PAIRING_CHANGED');
    const preferences = { preferences: input.preferences, consents: terms(input), completedAt };
    const { GSI2PK, GSI2SK } = keys.journeyByRealtor(state.primaryRealtorId, 2, completedAt, householdId);
    try {
      await db.send(new TransactWriteCommand({ TransactItems: [
        { ConditionCheck: { TableName: tableName, Key: keys.member(householdId, buyer.userId), ConditionExpression: 'userId = :user', ExpressionAttributeValues: { ':user': buyer.userId } } },
        { ConditionCheck: { TableName: tableName, Key: keys.pairingState(householdId), ConditionExpression: 'primaryRealtorId = :realtor', ExpressionAttributeValues: { ':realtor': state.primaryRealtorId } } },
        { Update: { TableName: tableName, Key: keys.household(householdId), UpdateExpression: 'SET onboardingStep = :done, onboardedAt = :now',
          ConditionExpression: 'onboardingStep = :pending', ExpressionAttributeValues: { ':done': 'completed', ':now': completedAt, ':pending': 'pending' } } },
        { Update: { TableName: tableName, Key: keys.journey(householdId), UpdateExpression: 'SET #stage = :ready, enteredAt = :now, GSI2PK = :pk, GSI2SK = :sk',
          ConditionExpression: '#stage = :started', ExpressionAttributeNames: { '#stage': 'stage' },
          ExpressionAttributeValues: { ':ready': 'get_ready', ':started': 'get_started', ':now': completedAt, ':pk': GSI2PK, ':sk': GSI2SK } } },
        insert(keys.stageEvent(householdId, completedAt), { type: 'onboarding.completed', previousStage: 'get_started', stage: 'get_ready', actorId: buyer.userId, occurredAt: completedAt }),
        insert(keys.buyerConsent(buyer.userId, householdId), { buyerUserId: buyer.userId, householdId, realtorId: state.primaryRealtorId, acceptedAt: completedAt, ...terms(input) }),
        insert(keys.prefsCurrent(householdId), { ...preferences, version: 1, updatedAt: completedAt, updatedBy: buyer.userId }),
        insert(keys.prefsVersion(householdId, 1), { preferences: input.preferences, version: 1, updatedAt: completedAt, updatedBy: buyer.userId }),
      ] }));
    } catch (error) {
      if (!conditional(error)) throw error;
      const current = await getHousehold(buyer);
      if (current.household && !current.household.onboardingRequired) return current;
      throw error;
    }
    return getHousehold(buyer);
  }

  return {
    async listInvites(user: UserRecord) {
      const invites: BuyerInvitation[] = [];
      let cursor: QueryCommandOutput['LastEvaluatedKey'];
      do {
        const result: QueryCommandOutput = await db.send(new QueryCommand({ TableName: tableName, ConsistentRead: true,
          KeyConditionExpression: 'PK = :owner AND begins_with(SK, :prefix)', ExclusiveStartKey: cursor,
          ExpressionAttributeValues: { ':owner': keys.realtorInvite(user.userId, '').PK, ':prefix': prefixes.realtorInvites },
        }));
        invites.push(...(result.Items ?? []).map((item) => inviteDto(item as Invite)));
        cursor = result.LastEvaluatedKey;
      } while (cursor);
      return invites.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async createInvite(user: UserRecord, input: InviteBuyerInput) {
      return saveInvite(user, input);
    },
    async resendInvite(user: UserRecord, id: string) {
      const previous = await get<Invite>(keys.realtorInvite(user.userId, id));
      if (!previous) throw previewError();
      if (previous.status === 'accepted') throw acceptedError();
      if (now().getTime() - Date.parse(previous.sentAt) < RESEND_DELAY_MS) throw cooldown();
      return saveInvite(user, { email: previous.email, buyerName: previous.buyerName }, previous);
    },
    async previewInvite(token: string) {
      const { record } = await inviteByToken(token);
      return { status: statusOf(record), realtorName: record.realtorName };
    },
    async getInvitedHousehold(user: UserRecord, id: string): Promise<{ household: InvitedHousehold | null }> {
      const invite = await get<Invite>(keys.realtorInvite(user.userId, id));
      if (!invite) throw previewError();
      if (invite.status !== 'accepted' || !invite.householdId || !invite.acceptedBy) return { household: null };
      const { householdId, acceptedBy, realtor: { realtorId, firmId } } = invite;
      const [profile, realtor, member, state, lock, journey, saved] = await Promise.all([
        get<{ displayName: string; onboardingStep?: string }>(keys.household(householdId)),
        get<Realtor>(keys.realtor(realtorId)),
        get<{ userId: string }>(keys.member(householdId, acceptedBy)),
        get<{ primaryRealtorId: string; firmId: string }>(keys.pairingState(householdId)),
        get<{ pairingId: string }>(keys.activeLock(householdId, realtorId)),
        get<{ stage: BuyerHousehold['stage'] }>(keys.journey(householdId)),
        get<BuyerHousehold['onboarding']>(keys.prefsCurrent(householdId)),
      ]);
      if (profile?.onboardingStep !== 'completed' || realtor?.userId !== user.userId || realtor.firmId !== firmId
        || member?.userId !== acceptedBy || state?.primaryRealtorId !== realtorId || state.firmId !== firmId
        || !lock?.pairingId || !saved?.completedAt || saved.consents?.dataSharing !== true) return { household: null };
      const pairing = await get<{ status: string; firmId: string; role: string }>(keys.pairing(householdId, realtorId, lock.pairingId));
      if (pairing?.status !== 'active' || pairing.firmId !== firmId || pairing.role !== 'PRIMARY') return { household: null };
      return { household: { householdId, displayName: profile.displayName, stage: journey?.stage ?? null,
        preferences: saved.preferences, completedAt: saved.completedAt } };
    },
    acceptInvite, getHousehold, completeOnboarding,
  };
}

export type HouseholdOnboardingRepo = ReturnType<typeof createDynamoHouseholdOnboardingRepo>;
