import process from 'node:process';
import { pool } from '../db/pool.js';
import { logger } from '../config/logger.js';
import {
    connectQueueRedis,
    disconnectQueueRedis,
} from '../queues/redis-connection.js';
import { createIngestionWorker } from './ingestion.worker.js';
import { ingestionJobRecovery } from './ingestion-job.recovery.js';
import { httpIngestionPipeline } from '../modules/ingestion/http-ingestion-pipeline.js';

let worker: ReturnType<typeof createIngestionWorker> | undefined;
let recoveryTimer: NodeJS.Timeout | undefined;
let recoveryRunning = false;
let shutdownPromise: Promise<void> | undefined;

async function runRecovery(): Promise<void> {
    if (recoveryRunning) return;

    recoveryRunning = true;

    try {
        const result = await ingestionJobRecovery.recoverExpiredJobs();

        if (result.recovered > 0 || result.failed > 0) {
            logger.warn(result, 'Expired ingestion jobs recovered');
        }
    } catch (error) {
        logger.error({ err: error }, 'Ingestion job recovery failed');
    } finally {
        recoveryRunning = false;
    }
}

async function shutdown(): Promise<void> {
    if (shutdownPromise) return shutdownPromise;

    shutdownPromise = (async () => {
        logger.info('Ingestion worker shutting down');

        if (recoveryTimer) clearInterval(recoveryTimer);

        const results = await Promise.allSettled([
            ...(worker ? [worker.close()] : []),
            pool.end(),
            disconnectQueueRedis(),
        ]);

        for (const result of results) {
            if (result.status === 'rejected') {
                logger.error(
                    { err: result.reason },
                    'Ingestion worker shutdown error',
                );
            }
        }

        logger.info('Ingestion worker stopped');
    })();

    return shutdownPromise;
}

process.once('SIGINT', () => {
    void shutdown().then(() => { process.exitCode = 0; });
});

process.once('SIGTERM', () => {
    void shutdown().then(() => { process.exitCode = 0; });
});

async function main(): Promise<void> {
    await pool.query('SELECT 1');
    await connectQueueRedis();

    await runRecovery();
    recoveryTimer = setInterval(() => {
        void runRecovery();
    }, 5_000);

    worker = createIngestionWorker(httpIngestionPipeline);
    logger.info('Ingestion worker started');
}

main().catch(async (error: unknown) => {
    logger.fatal({ err: error }, 'Ingestion worker startup failed');
    await shutdown();
    process.exitCode = 1;
});
