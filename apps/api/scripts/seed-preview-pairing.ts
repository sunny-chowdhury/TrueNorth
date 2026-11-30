import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { keys, prefixes, PRIMARY_REALTOR_PERMISSIONS, sha256Hex } from '@truenorth/shared';

const tableName = 'truenorth-dev-main';
const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: process.env.AWS_REGION ?? 'us-east-1' }));
const previewId = (id: string) => `preview-${sha256Hex(id).slice(0, 24)}`;

async function findUser(email: string, role: 'BUYER' | 'REALTOR') {
  const result = await db.send(new QueryCommand({
    TableName: tableName, IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :email',
    ExpressionAttributeValues: { ':email': keys.userByEmail(email, '').GSI1PK },
  }));
  const candidates = (result.Items ?? []).filter((item) => item.status === 'active' && item.roles?.includes(role));
  if (candidates.length !== 1 || result.LastEvaluatedKey) throw new Error(`Expected one active ${role} preview account for the supplied email.`);
  const userId: unknown = candidates[0]!.userId;
  if (typeof userId !== 'string' || !userId) throw new Error(`The ${role} account has an invalid user ID.`);
  return userId;
}

async function findByUser(partition: string, prefix: string) {
  return db.send(new QueryCommand({
    TableName: tableName, IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :user AND begins_with(GSI1SK, :prefix)',
    ExpressionAttributeValues: { ':user': partition, ':prefix': prefix },
    Limit: 2,
  }));
}

async function run(buyerEmail: string, realtorEmail: string) {
  const [buyerUserId, realtorUserId] = await Promise.all([findUser(buyerEmail, 'BUYER'), findUser(realtorEmail, 'REALTOR')]);
  if (buyerUserId === realtorUserId) throw new Error('Use two distinct preview accounts.');
  const householdId = previewId(buyerUserId);
  const pairingId = previewId(`${buyerUserId}/${realtorUserId}`);
  const [memberships, profiles] = await Promise.all([
    findByUser(keys.memberByUser(buyerUserId, '').GSI1PK, prefixes.households),
    findByUser(keys.realtorByUser(realtorUserId, '').GSI1PK, prefixes.realtors),
  ]);
  if (profiles.LastEvaluatedKey || (profiles.Items?.length ?? 0) > 1) throw new Error('The Realtor has more than one profile.');
  const profile = profiles.Items?.[0];
  const realtorId: unknown = profile ? profile.realtorId ?? profile.PK?.replace(/^REALTOR#/, '') : previewId(realtorUserId);
  const firmId: unknown = profile ? profile.firmId : previewId(`firm/${realtorUserId}`);
  if (typeof realtorId !== 'string' || !realtorId || typeof firmId !== 'string' || !firmId) throw new Error('The Realtor profile needs a firm and Realtor ID.');
  if (memberships.Items?.length || memberships.LastEvaluatedKey) {
    const record = await db.send(new GetCommand({ TableName: tableName, Key: keys.pairing(householdId, realtorId, pairingId), ConsistentRead: true }));
    if (memberships.Items?.length === 1 && !memberships.LastEvaluatedKey && memberships.Items[0]?.PK === keys.household(householdId).PK && record.Item?.status === 'active') {
      return householdId;
    }
    throw new Error('The Buyer already belongs to a Household. Use an unpaired preview account.');
  }

  const now = new Date().toISOString();
  const member = { userId: buyerUserId, memberRole: 'OWNER', canSign: true };
  const items: Record<string, unknown>[] = [
    { ...keys.household(householdId), ...keys.householdByFirm(firmId, householdId), householdId, firmId,
      displayName: 'Sample buyer household', timezone: 'America/Phoenix', members: [member], createdBy: realtorUserId },
    { ...keys.member(householdId, buyerUserId), ...keys.memberByUser(buyerUserId, householdId), ...member, joinedAt: now },
    { ...keys.pairing(householdId, realtorId, pairingId), ...keys.pairingByRealtor(realtorId, householdId, pairingId),
      householdId, realtorId, pairingId, firmId, role: 'PRIMARY', status: 'active', permissions: PRIMARY_REALTOR_PERMISSIONS, createdAt: now, acceptedAt: now },
    { ...keys.pairingState(householdId), primaryRealtorId: realtorId, firmId, activeCount: 1 },
    { ...keys.activeLock(householdId, realtorId), pairingId },
  ];
  if (!profile) items.push(
    { ...keys.firm(firmId), firmId, name: 'Sample Realty', ownerIds: [realtorUserId] },
    { ...keys.firmMember(firmId, realtorUserId), ...keys.firmMemberByUser(realtorUserId, firmId), userId: realtorUserId, firmId, firmRole: 'OWNER' },
    { ...keys.realtor(realtorId), ...keys.realtorByUser(realtorUserId, realtorId), realtorId, userId: realtorUserId, firmId, verified: false },
  );
  await db.send(new TransactWriteCommand({ TransactItems: items.map((Item) => ({
    Put: { TableName: tableName, Item, ConditionExpression: 'attribute_not_exists(PK)' },
  })) }));
  return householdId;
}

const [environment, buyerEmail, realtorEmail] = process.argv.slice(2);
if (environment !== '--dev' || !buyerEmail || !realtorEmail || process.argv.length !== 5) {
  console.error('Usage: npx tsx apps/api/scripts/seed-preview-pairing.ts --dev <buyer-email> <realtor-email>');
  process.exitCode = 1;
} else {
  void run(buyerEmail.trim(), realtorEmail.trim()).then((householdId) => {
    console.log(`Preview Household available: ${householdId}`);
  }, (error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Unable to provision the preview pairing.');
    process.exitCode = 1;
  });
}
