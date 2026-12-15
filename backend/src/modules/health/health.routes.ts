
import { Router } from 'express';
import { pool } from '../../db/pool.js';
import { redis } from '../../db/redis.js';
import { logger } from '../../config/logger.js';

export const healthRouter = Router();

// Liveness: checks whether the API process is alive.
healthRouter.get('/live', (_req, res) => {
    res.status(200).json({
        success: true,
        data: { status: 'alive' },
    });
});

// Readiness: checks all required infrastructure dependencies.
healthRouter.get('/ready', async (_req, res) => {
    const [databaseResult, redisResult] = await Promise.allSettled([
        pool.query('SELECT 1'),
        redis.ping(),
    ]);

    const database = databaseResult.status === 'fulfilled'
        ? 'connected'
        : 'disconnected';

    const redisStatus = redisResult.status === 'fulfilled'
        ? 'connected'
        : 'disconnected';

    const ready = database === 'connected' && redisStatus === 'connected';

    if (!ready) {
        logger.error(
            {
                databaseError:
                    databaseResult.status === 'rejected'
                        ? databaseResult.reason
                        : undefined,
                redisError:
                    redisResult.status === 'rejected'
                        ? redisResult.reason
                        : undefined,
            },
            'Readiness check failed',
        );
    }

    res.status(ready ? 200 : 503).json({
        success: ready,
        data: {
            status: ready ? 'ready' : 'not_ready',
            database,
            redis: redisStatus,
        },
        ...(!ready && {
            error: {
                code: 'SERVICE_UNAVAILABLE',
                message: 'One or more dependencies are unavailable',
            },
        }),
    });
});
