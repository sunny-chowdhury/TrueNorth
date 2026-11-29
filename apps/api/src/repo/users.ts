import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { keys, UserRole } from '@truenorth/shared';
import { ulid } from 'ulid';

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
export interface UserRepo {
  findByCognitoSub(sub: string): Promise<UserRecord | null>;
  createFromIdToken(input: { sub: string; email: string; name?: string }): Promise<UserRecord>;
}

export function createDynamoUserRepo(opts: { tableName: string; client?: DynamoDBDocumentClient }): UserRepo {
  const doc = opts.client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });

  return {
    async findByCognitoSub(sub) {
      const found = await doc.send(new QueryCommand({
        TableName: opts.tableName,
        IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :pk',
        ExpressionAttributeValues: { ':pk': `COGNITO#${sub}` },
        Limit: 1,
      }));
      const hit = found.Items?.[0];
      if (hit) {
        const full = await doc.send(new GetCommand({ TableName: opts.tableName, Key: keys.user(hit.userId as string) }));
        if (full.Item) return full.Item as UserRecord;
      }
      return null;
    },

    async createFromIdToken({ sub, email, name }) {
      // First authenticated call: create the user. Default role BUYER (tech spec §3.2);
      // Realtor role is granted by the /signup/realtor onboarding flow, ADMIN only by an Admin.
      const userId = ulid();
      const record: UserRecord = {
        userId, cognitoSub: sub, email: email.toLowerCase(), name,
        roles: ['BUYER'], status: 'active', createdAt: new Date().toISOString(),
      };
      await doc.send(new PutCommand({
        TableName: opts.tableName,
        Item: { ...keys.user(userId), ...keys.userByEmail(email, userId), ...keys.userByCognitoSub(sub, userId), ...record },
        ConditionExpression: 'attribute_not_exists(PK)',
      }));
      return record;
    },
  };
}
