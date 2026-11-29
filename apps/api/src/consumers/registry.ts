import { logger } from '../utils/logger';

/** EventBridge event as delivered to SQS by a rule target (tech spec §2, §9). */
export interface EventEnvelope<T = Record<string, unknown>> {
  id: string;
  'detail-type': string;
  source: string;
  time: string;
  detail: T;
}

export type Consumer = (event: EventEnvelope) => Promise<void>;

/**
 * Event type → consumer. M1 fills in journey (consents.completed, envelope.completed, deal.status_changed),
 * M2 ranking (reaction.set), M5 attention (message.created, tour.requested, …).
 * Consumers must be idempotent: SQS delivers at least once.
 */
export const consumers: Record<string, Consumer> = {
  'system.ping': async (event) => {
    logger.info('ping', { id: event.id });
  },
};
