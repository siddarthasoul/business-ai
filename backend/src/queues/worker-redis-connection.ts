import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export const workerRedis = new Redis(env.REDIS_URL, {
    connectTimeout: env.REDIS_CONNECT_TIMEOUT_MS,
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: true,
    retryStrategy: (times) => Math.min(times * 500, 5000),
});

workerRedis.on('connect', () => {
    logger.info('Ingestion worker Redis connection established');
});

workerRedis.on('ready', () => {
    logger.info('Ingestion worker Redis connection is ready');
});

workerRedis.on('error', (error) => {
    logger.error({ err: error }, 'Ingestion worker Redis connection error');
});

workerRedis.on('close', () => {
    logger.warn('Ingestion worker Redis connection closed');
});

export async function connectWorkerRedis(): Promise<void> {
    if (workerRedis.status === 'wait') {
        await workerRedis.connect();
    }

    await workerRedis.ping();
}

export async function disconnectWorkerRedis(): Promise<void> {
    if (workerRedis.status !== 'end') {
        await workerRedis.quit();
    }
}