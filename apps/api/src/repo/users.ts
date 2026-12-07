import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { keys, sha256Hex, UserRole } from '@turnnorth/shared';

export interface UserRecord {
  userId: string;
  cognitoSub: string;
  email: string;
  name?: string;
  roles: UserRole[];
  status: 'active' | 'suspended' | 'deactivated';
  createdAt: string;
}

/**
 * Platform users keyed by Cognito `sub`. No Cognito triggers: the user is created by the server-side
 * login exchange (`POST /auth/google`), which holds the ID token and therefore the verified email.
 * Access tokens carry no email claim, so request middleware only ever looks users up.
 */
export type PortalRole = 'BUYER' | 'REALTOR';

export interface UserRepo {
  findByCognitoSub(sub: string): Promise<UserRecord | null>;
  enablePortalRole(input: { userId: string; sub: string; email: string; role: PortalRole }): Promise<UserRecord | null>;
  createFromIdToken(input: { sub: string; email: string; name?: string; initialRole?: PortalRole }): Promise<UserRecord>;
}

export function createDynamoUserRepo(opts: { tableName: string; client?: DynamoDBDocumentClient }): UserRepo {
  const doc = opts.client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
  // A stable key converges concurrent first logins. The GSI lookup still supports existing user IDs.
  const identityId = (sub: string) => sha256Hex(`cognito:${sub}`);
  async function readUser(userId: string): Promise<UserRecord | null> {
    const result = await doc.send(new GetCommand({
      TableName: opts.tableName,
      Key: keys.user(userId),
      ConsistentRead: true,
    }));
    return (result.Item as UserRecord | undefined) ?? null;
  }

  return {
    async findByCognitoSub(sub) {
      const direct = await readUser(identityId(sub));
      if (direct) return direct;
      const found = await doc.send(new QueryCommand({
        TableName: opts.tableName,
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk',
        ExpressionAttributeValues: { ':pk': `COGNITO#${sub}` },
        Limit: 1,
      }));
      const hit = found.Items?.[0];
      return hit ? readUser(hit.userId as string) : null;
    },

    async enablePortalRole({ userId, sub, email, role }) {
      const normalizedEmail = email.toLowerCase();
      const otherRole = role === 'BUYER' ? 'REALTOR' : 'BUYER';
      try {
        const result = await doc.send(new UpdateCommand({
          TableName: opts.tableName,
          Key: keys.user(userId),
          UpdateExpression: 'SET #roles = list_append(#roles, :newRoles)',
          ConditionExpression: '#sub = :sub AND #email = :email AND #status = :active AND contains(#roles, :existingRole) AND NOT contains(#roles, :newRole)',
          ExpressionAttributeNames: { '#roles': 'roles', '#sub': 'cognitoSub', '#email': 'email', '#status': 'status' },
          ExpressionAttributeValues: {
            ':sub': sub, ':email': normalizedEmail, ':active': 'active', ':existingRole': otherRole,
            ':newRole': role, ':newRoles': [role],
          },
          ReturnValues: 'ALL_NEW',
        }));
        return (result.Attributes as UserRecord | undefined) ?? null;
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'ConditionalCheckFailedException') throw error;
        const current = await readUser(userId);
        return current?.cognitoSub === sub && current.email === normalizedEmail
          && current.status === 'active' && current.roles.includes(role) ? current : null;
      }
    },

    async createFromIdToken({ sub, email, name, initialRole = 'BUYER' }) {
      const userId = identityId(sub);
      const record: UserRecord = {
        userId, cognitoSub: sub, email: email.toLowerCase(), name,
        roles: [initialRole], status: 'active', createdAt: new Date().toISOString(),
      };
      try {
        await doc.send(new PutCommand({
          TableName: opts.tableName,
          Item: { ...keys.user(userId), ...keys.userByEmail(email, userId), ...keys.userByCognitoSub(sub, userId), ...record },
          ConditionExpression: 'attribute_not_exists(PK)',
        }));
        return record;
      } catch (error) {
        if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
          const concurrentUser = await readUser(userId);
          if (concurrentUser) return concurrentUser;
        }
        throw error;
      }
    },
  };
}
