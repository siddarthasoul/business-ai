import { pool } from './pool.js';
import { logger } from '../config/logger.js';
import process from 'node:process';

async function checkConnection(): Promise<void> {
  try {
    const result = await pool.query<{
      database: string;
      current_user: string;
      version: string;
    }>(`
      SELECT
        current_database() AS database,
        current_user,
        version()
    `);

    logger.info(result.rows[0], 'PostgreSQL connection successful');
  } catch (error) {
    logger.error({ err: error }, 'PostgreSQL connection failed');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

await checkConnection();