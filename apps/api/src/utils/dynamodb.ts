// Adapted from Sustain's utils/dynamodb.ts; GSI2 helpers arrive with M1.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { config } from './config';

export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region: config.region }), {
  marshallOptions: { removeUndefinedValues: true },
});

export async function getItem(tableName: string, key: Record<string, unknown>) {
  const result = await ddb.send(new GetCommand({ TableName: tableName, Key: key }));
  return result.Item;
}

export async function putItem(tableName: string, item: Record<string, unknown>, conditionExpression?: string) {
  return ddb.send(new PutCommand({ TableName: tableName, Item: item, ConditionExpression: conditionExpression }));
}

export async function query(
  tableName: string,
  keyConditionExpression: string,
  values: Record<string, unknown>,
  options: { indexName?: string; limit?: number; scanIndexForward?: boolean } = {},
) {
  return ddb.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: keyConditionExpression,
      ExpressionAttributeValues: values,
      IndexName: options.indexName,
      Limit: options.limit,
      ScanIndexForward: options.scanIndexForward,
    }),
  );
}
