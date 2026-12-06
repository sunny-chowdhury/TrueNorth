import assert from 'node:assert/strict';
import { ConditionalCheckFailedException, TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  type DynamoDBDocumentClient,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';

type Row = Record<string, unknown>;
type Write = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

function splitTopLevel(expression: string, separator: 'AND' | 'OR') {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (const match of expression.matchAll(/\(|\)| AND | OR /g)) {
    const token = match[0].trim();
    if (token === '(') depth++;
    if (token === ')') depth--;
    if (depth === 0 && token === separator) {
      parts.push(expression.slice(start, match.index));
      start = match.index + match[0].length;
    }
  }
  return [...parts, expression.slice(start)];
}

function matchesExpression(expression: string, row: Row | undefined, names: Record<string, string>, values: Row): boolean {
  const readPath = (path: string) => path.split('.').reduce<unknown>((part, field) =>
    (part as Row | undefined)?.[names[field] ?? field], row);
  const evaluate = (clause: string): boolean => {
    const alternatives = splitTopLevel(clause, 'OR');
    if (alternatives.length > 1) return alternatives.some(evaluate);
    const requirements = splitTopLevel(clause, 'AND');
    if (requirements.length > 1) return requirements.every(evaluate);
    if (clause.startsWith('(') && clause.endsWith(')')) return evaluate(clause.slice(1, -1));
    const attribute = /^attribute_(exists|not_exists)\(([^)]+)\)$/.exec(clause);
    if (attribute) return (readPath(attribute[2]!) !== undefined) === (attribute[1] === 'exists');
    const contains = /^(NOT )?contains\(([^,]+), (:\w+)\)$/.exec(clause);
    if (contains) {
      const list = readPath(contains[2]!);
      const found = Array.isArray(list) && list.includes(values[contains[3]!]);
      return contains[1] ? !found : found;
    }
    const inList = /^([#\w.]+) IN \(([^)]+)\)$/.exec(clause);
    if (inList) return inList[2]!.split(',').some((item) => values[item.trim()] === readPath(inList[1]!));
    const comparison = /^([#\w.]+) (=|<>|<|>|<=|>=) (:\w+)$/.exec(clause);
    if (!comparison) throw new Error(`Unsupported Dynamo condition: ${clause}`);
    const [, field, operator, parameter] = comparison;
    const actual = readPath(field!);
    const expected = values[parameter!];
    if (operator === '=') return actual === expected;
    if (operator === '<>') return actual !== undefined && actual !== expected;
    if ((typeof actual !== 'string' || typeof expected !== 'string') && (typeof actual !== 'number' || typeof expected !== 'number')) return false;
    if (operator === '<') return actual < expected;
    if (operator === '>') return actual > expected;
    return operator === '<=' ? actual <= expected : actual >= expected;
  };
  return evaluate(expression);
}

export function inMemoryDynamo() {
  const rows = new Map<string, { table: string; item: Row }>();
  const address = (table: string, key: Row) => JSON.stringify([table, key.PK, key.SK]);
  const read = (table: string, key: Row) => rows.get(address(table, key))?.item;
  const store = (table: string, item: Row) => rows.set(address(table, item), { table, item });
  type Action = NonNullable<Write['ConditionCheck'] | Write['Put'] | Write['Update'] | Write['Delete']>;
  function targetKey(write: Action) {
    return ('Item' in write ? write.Item : write.Key)!;
  }
  function conditionMatches(write: Action) {
    const { ConditionExpression, ExpressionAttributeNames = {}, ExpressionAttributeValues = {} } = write;
    return !ConditionExpression || matchesExpression(ConditionExpression, read(write.TableName!, targetKey(write)),
      ExpressionAttributeNames, ExpressionAttributeValues);
  }
  function checkSingleCondition(write: Action) {
    if (!conditionMatches(write)) throw new ConditionalCheckFailedException({ $metadata: {}, message: 'Fixture condition failed' });
  }

  function applyUpdate(update: NonNullable<Write['Update']>) {
    const listAppend = /^SET (#\w+) = list_append\(\1, (:\w+)\)$/.exec(update.UpdateExpression ?? '');
    if (listAppend) {
      const item = { ...read(update.TableName!, update.Key!) };
      const key = update.ExpressionAttributeNames![listAppend[1]!]!;
      const addition = update.ExpressionAttributeValues![listAppend[2]!] as unknown[];
      item[key] = [...item[key] as unknown[], ...addition];
      store(update.TableName!, item);
      return item;
    }
    const changes = /^SET (.+?)(?: ADD ([#\w]+) (:\w+))?$/.exec(update.UpdateExpression ?? '');
    if (!changes) throw new Error(`Unsupported Dynamo update: ${update.UpdateExpression}`);
    const item = { ...update.Key!, ...read(update.TableName!, update.Key!) };
    for (const assignment of changes[1]!.split(', ')) {
      const [field, parameter] = assignment.split(' = ');
      item[update.ExpressionAttributeNames?.[field!] ?? field!] = update.ExpressionAttributeValues?.[parameter!];
    }
    const [, , addField, addParam] = changes;
    if (addField && addParam) {
      const field = update.ExpressionAttributeNames?.[addField] ?? addField;
      item[field] = Number(item[field] ?? 0) + Number(update.ExpressionAttributeValues?.[addParam]);
    }
    store(update.TableName!, item);
    return item;
  }
  return { send: async (command: unknown) => {
    if (command instanceof GetCommand) {
      return { Item: read(command.input.TableName!, command.input.Key!) };
    }
    if (command instanceof PutCommand) {
      checkSingleCondition(command.input);
      store(command.input.TableName!, command.input.Item!);
      return {};
    }
    if (command instanceof DeleteCommand) {
      checkSingleCondition(command.input);
      rows.delete(address(command.input.TableName!, command.input.Key!));
      return {};
    }
    if (command instanceof UpdateCommand) {
      checkSingleCondition(command.input);
      return { Attributes: applyUpdate(command.input) };
    }
    if (command instanceof QueryCommand) {
      const { TableName, KeyConditionExpression, ExpressionAttributeNames = {}, ExpressionAttributeValues = {}, Limit, ScanIndexForward, FilterExpression } = command.input;
      const match = /^([#\w]+) = (:\w+)(?: AND (?:begins_with\(([#\w]+), (:\w+)\)|([#\w]+) BETWEEN (:\w+) AND (:\w+)))?$/.exec(KeyConditionExpression!);
      if (!match) throw new Error(`Unsupported Dynamo query: ${KeyConditionExpression}`);
      const [, partitionField, partitionParam, prefixField, prefixParam, rangeField, rangeStart, rangeEnd] = match;
      const partition = ExpressionAttributeNames[partitionField!] ?? partitionField!;
      const sortField = prefixField ?? rangeField ?? 'SK';
      const sortKey = ExpressionAttributeNames[sortField] ?? sortField;
      const items = [...rows.values()]
        .filter(({ table, item }) => table === TableName && item[partition] === ExpressionAttributeValues[partitionParam!])
        .map(({ item }) => item)
        .filter((item) => prefixParam ? String(item[sortKey]).startsWith(String(ExpressionAttributeValues[prefixParam]))
          : !rangeStart || (String(item[sortKey]) >= String(ExpressionAttributeValues[rangeStart]) && String(item[sortKey]) <= String(ExpressionAttributeValues[rangeEnd!])))
        .sort((left, right) => String(left[sortKey]).localeCompare(String(right[sortKey])) * (ScanIndexForward === false ? -1 : 1));
      const page = items.slice(0, Limit);
      const filtered = FilterExpression ? page.filter((item) =>
        matchesExpression(FilterExpression, item, ExpressionAttributeNames, ExpressionAttributeValues)) : page;
      return { Items: filtered, Count: filtered.length };
    }
    if (command instanceof TransactWriteCommand) {
      const writes = command.input.TransactItems!;
      const targets = writes.map((write) => {
        const action = (write.ConditionCheck ?? write.Put ?? write.Update ?? write.Delete)!;
        return address(action.TableName!, targetKey(action));
      });
      assert.equal(new Set(targets).size, targets.length, 'DynamoDB transactions must target unique items');
      const reasons = writes.map((write) => {
        const action = (write.ConditionCheck ?? write.Put ?? write.Update ?? write.Delete)!;
        return { Code: conditionMatches(action) ? 'None' : 'ConditionalCheckFailed' };
      });
      if (reasons.some(({ Code }) => Code !== 'None')) {
        throw new TransactionCanceledException({ $metadata: {}, CancellationReasons: reasons, message: 'Fixture condition failed' });
      }
      for (const write of writes) {
        if (write.Put) store(write.Put.TableName!, write.Put.Item!);
        if (write.Update) applyUpdate(write.Update);
        if (write.Delete) rows.delete(address(write.Delete.TableName!, write.Delete.Key!));
      }
      return {};
    }
    throw new Error('Unexpected Dynamo command');
  } } as unknown as DynamoDBDocumentClient;
}
