
import { Redis } from 'ioredis';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

export const redis = new Redis(env.REDIS_URL, {
    connectTimeout: env.REDIS_CONNECT_TIMEOUT_MS,
    maxRetriesPerRequest: env.REDIS_MAX_RETRIES,
    enableReadyCheck: true,
    lazyConnect: true,
});

redis.on('connect', () => {
    logger.info('Redis connection established');
});

redis.on('ready', () => {
    logger.info('Redis is ready');
});

redis.on('error', (error) => {
    logger.error({ err: error }, 'Redis connection error');
});

redis.on('close', () => {
    logger.warn('Redis connection closed');
});

export async function connectRedis(): Promise<void> {
    if (redis.status === 'wait') {
        await redis.connect();
    }

    await redis.ping();
}

export async function disconnectRedis(): Promise<void> {
    if (redis.status !== 'end') {
        await redis.quit();
    }
}
