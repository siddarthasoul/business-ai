import process from 'node:process';
import { dispatchOutboxBatch } from './outbox-dispatcher.js';
import { pool } from '../db/pool.js';
import {
    connectQueueRedis,
    disconnectQueueRedis,
} from '../queues/redis-connection.js';
import { ingestionQueue } from '../queues/ingestion.queue.js';
import { logger } from '../config/logger.js';

const POLL_INTERVAL_MS = 1000;
const ERROR_RETRY_INTERVAL_MS = 3000;

let isShuttingDown = false;
let shutdownPromise: Promise<void> | undefined;
let activeIteration: Promise<void> | undefined;

const sleep = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, milliseconds));

async function shutdown(): Promise<void> {
    if (shutdownPromise) return shutdownPromise;

    isShuttingDown = true;

    shutdownPromise = (async () => {
        logger.info('Outbox dispatcher shutting down');

        // Allow the active batch to finish before closing its dependencies.
        if (activeIteration) {
            await activeIteration;
        }

        const results = await Promise.allSettled([
            ingestionQueue.close(),
            pool.end(),
            disconnectQueueRedis(),
        ]);

        for (const result of results) {
            if (result.status === 'rejected') {
                logger.error(
                    { err: result.reason },
                    'Error during dispatcher shutdown',
                );
            }
        }

        logger.info('Outbox dispatcher stopped');
    })();

    return shutdownPromise;
}

process.once('SIGINT', () => {
    void shutdown().then(() => {
        process.exitCode = 0;
    });
});

process.once('SIGTERM', () => {
    void shutdown().then(() => {
        process.exitCode = 0;
    });
});

async function main(): Promise<void> {
    await pool.query('SELECT 1');
    await connectQueueRedis();

    logger.info('Outbox dispatcher started');

    while (!isShuttingDown) {
        activeIteration = (async () => {
            try {
                const dispatched = await dispatchOutboxBatch();

                if (dispatched === 0 && !isShuttingDown) {
                    await sleep(POLL_INTERVAL_MS);
                }
            } catch (error) {
                logger.error(
                    { err: error },
                    'Outbox dispatcher iteration failed',
                );

                if (!isShuttingDown) {
                    await sleep(ERROR_RETRY_INTERVAL_MS);
                }
            }
        })();

        try {
            await activeIteration;
        } finally {
            activeIteration = undefined;
        }
    }
}

main().catch(async (error: unknown) => {
    logger.fatal({ err: error }, 'Outbox dispatcher startup failed');
    await shutdown();
    process.exitCode = 1;
});
