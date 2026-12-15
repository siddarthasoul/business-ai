
import process from 'node:process';
import { app } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { pool } from './db/pool.js';
import { connectRedis, disconnectRedis } from './db/redis.js';

async function closeDependencies(): Promise<void> {
    const results = await Promise.allSettled([
        pool.end(),
        disconnectRedis(),
    ]);

    results.forEach((result, index) => {
        const dependency = index === 0 ? 'PostgreSQL' : 'Redis';

        if (result.status === 'rejected') {
            logger.error(
                { err: result.reason, dependency },
                `${dependency} shutdown failed`,
            );
            process.exitCode = 1;
        } else {
            logger.info(`${dependency} connection closed`);
        }
    });
}

async function startServer(): Promise<void> {
    // Verify required dependencies before accepting requests.
    await pool.query('SELECT 1');
    logger.info('PostgreSQL connection established');

    await connectRedis();

    const server = app.listen(env.PORT, () => {
        logger.info(
            { port: env.PORT, environment: env.NODE_ENV },
            'Business AI API server started',
        );
    });

    let shuttingDown = false;

    const shutdown = (signal: string): void => {
        if (shuttingDown) return;
        shuttingDown = true;

        logger.info({ signal }, 'Graceful shutdown started');

        const forceExit = setTimeout(() => {
            logger.fatal('Graceful shutdown timed out');
            process.exit(1);
        }, 10000);

        forceExit.unref();

        server.close(async (error) => {
            if (error) {
                logger.error({ err: error }, 'HTTP server shutdown failed');
                process.exitCode = 1;
            }

            try {
                await closeDependencies();
            } finally {
                clearTimeout(forceExit);
                process.exit();
            }
        });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch(async (error: unknown) => {
    logger.fatal({ err: error }, 'Server startup failed');

    try {
        await closeDependencies();
    } finally {
        process.exit(1);
    }
});
