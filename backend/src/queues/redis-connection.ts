
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export const queueRedis = new Redis(env.REDIS_URL, {
    connectTimeout: env.REDIS_CONNECT_TIMEOUT_MS,

    // Required by BullMQ.
    // Do not use the API Redis client's retry setting here.
    maxRetriesPerRequest: null,

    enableReadyCheck: true,
    lazyConnect: true,

    // Retry Redis connections with a capped delay.
    retryStrategy: (times) => Math.min(times * 500, 5000),
});

queueRedis.on('connect', () => {
    logger.info('BullMQ Redis connection established');
});

queueRedis.on('ready', () => {
    logger.info('BullMQ Redis connection is ready');
});

queueRedis.on('error', (error) => {
    logger.error({ err: error }, 'BullMQ Redis connection error');
});

queueRedis.on('close', () => {
    logger.warn('BullMQ Redis connection closed');
});

export async function connectQueueRedis(): Promise<void> {
    if (queueRedis.status === 'wait') {
        await queueRedis.connect();
    }

    await queueRedis.ping();
}

export async function disconnectQueueRedis(): Promise<void> {
    if (queueRedis.status !== 'end') {
        await queueRedis.quit();
    }
}
