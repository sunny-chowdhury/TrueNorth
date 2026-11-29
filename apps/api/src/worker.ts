// Worker service entrypoint (same image as api; command `node apps/api/dist/worker.js`).
// Long-polls the worker SQS queue. Consumers (journey, attention, ranking, notify,
// signing-completion) register in `handlers` as milestones land.
import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient, type Message } from '@aws-sdk/client-sqs';
import { config } from './utils/config';
import { logger } from './utils/logger';

type Handler = (detail: unknown, message: Message) => Promise<void>;

const handlers: Record<string, Handler> = {
  'system.ping': async (detail) => {
    logger.info('worker received ping', { detail });
  },
};

const sqs = new SQSClient({ region: config.region });
let running = true;

export async function handleMessage(message: Message) {
  const body = JSON.parse(message.Body || '{}');
  // EventBridge → SQS delivers the full event envelope.
  const type: string = body['detail-type'] || body.type || 'unknown';
  const handler = handlers[type];
  if (!handler) {
    logger.warn('no handler for message type; acking', { type });
    return;
  }
  await handler(body.detail ?? body, message);
}

async function poll() {
  if (!config.workerQueueUrl) throw new Error('WORKER_QUEUE_URL is not set');
  logger.info('worker started', { queue: config.workerQueueUrl, version: config.version });

  while (running) {
    try {
      const { Messages = [] } = await sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: config.workerQueueUrl,
          MaxNumberOfMessages: 10,
          WaitTimeSeconds: 20,
        }),
      );
      for (const message of Messages) {
        try {
          await handleMessage(message);
          await sqs.send(new DeleteMessageCommand({ QueueUrl: config.workerQueueUrl, ReceiptHandle: message.ReceiptHandle }));
        } catch (err) {
          // Not deleted: SQS redelivers, then moves to the DLQ after maxReceiveCount.
          logger.error('message handling failed', { messageId: message.MessageId, err });
        }
      }
    } catch (err) {
      logger.error('receive failed', { err });
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
  logger.info('worker stopped');
}

process.on('SIGTERM', () => {
  logger.info('SIGTERM received, finishing current batch');
  running = false;
});

if (require.main === module) {
  poll().catch((err) => {
    logger.error('worker crashed', { err });
    process.exit(1);
  });
}
