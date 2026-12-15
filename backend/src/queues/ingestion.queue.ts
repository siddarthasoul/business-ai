
import { Queue } from 'bullmq';
import { queueRedis } from './redis-connection.js';

export interface IngestionJobPayload {
    ingestionJobId: string;
}

export const INGESTION_QUEUE_NAME = 'document-ingestion';

export const ingestionQueue = new Queue<IngestionJobPayload>(
    INGESTION_QUEUE_NAME,
    {
        connection: queueRedis,

        defaultJobOptions: {
            attempts: 1,

            backoff: {
                type: 'exponential',
                delay: 2000,
            },

            // Keep successful jobs for 24 hours.
            removeOnComplete: {
                age: 24 * 60 * 60,
                count: 1000,
            },

            // Keep failed jobs for 7 days for debugging.
            removeOnFail: {
                age: 7 * 24 * 60 * 60,
                count: 5000,
            },
        },
    },
);
