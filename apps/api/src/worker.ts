import 'dotenv/config';
import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { consumers, EventEnvelope } from './consumers/registry';
import { logger } from './utils/logger';

/**
 * The `worker` ECS service (same image as `api`, command `node dist/worker.js`).
 * Long-polls each SQS queue fed by EventBridge rules and dispatches by `detail-type`.
 * A message that throws is left on the queue; SQS redrives it and, after 5 receives, moves it to the DLQ.
 */

const sqs = new SQSClient({});
const queues = (process.env.WORKER_QUEUE_URLS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
let running = true;

async function pollQueue(queueUrl: string) {
  while (running) {
    try {
      const res = await sqs.send(new ReceiveMessageCommand({ QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 20 }));
      for (const msg of res.Messages ?? []) {
        const event = JSON.parse(msg.Body ?? '{}') as EventEnvelope;
        const handler = consumers[event['detail-type']];
        if (!handler) {
          logger.warn('no consumer for event; deleting', { type: event['detail-type'], queueUrl });
        } else {
          try {
            await handler(event);
          } catch (err) {
            logger.error('consumer failed; leaving for redrive', { type: event['detail-type'], err: (err as Error).message });
            continue;
          }
        }
        await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: msg.ReceiptHandle! }));
      }
    } catch (err) {
      logger.error('poll error', { queueUrl, err: (err as Error).message });
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

process.on('SIGTERM', () => {
  logger.info('worker draining');
  running = false;
});

if (!queues.length) {
  logger.warn('WORKER_QUEUE_URLS is empty; worker idle');
} else {
  logger.info('worker started', { queues: queues.length });
  void Promise.all(queues.map(pollQueue)).then(() => process.exit(0));
}
