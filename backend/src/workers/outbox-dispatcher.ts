
import { randomUUID } from 'node:crypto';
import { pool } from '../db/pool.js';
import { logger } from '../config/logger.js';
import { ingestionQueue } from '../queues/ingestion.queue.js';

const BATCH_SIZE = 10;
const LOCK_DURATION_MS = 30_000;
const MAX_RETRY_DELAY_MS = 5 * 60 * 1000;

interface ClaimedOutboxEvent {
    id: string;
    knowledge_space_id: string;
    ingestion_job_id: string;
    attempt_count: number;
    max_attempts: number;
}

const dispatcherId = randomUUID();

async function claimOutboxEvents(): Promise<ClaimedOutboxEvent[]> {
    const client = await pool.connect();

    try {
        await client.query('BEGIN');

        // Exhausted events are no longer eligible for publishing.
        await client.query(`
            UPDATE job_outbox
            SET
                status = 'dead',
                locked_by = NULL,
                locked_until = NULL,
                last_error = COALESCE(
                    last_error,
                    'Maximum publishing attempts exhausted'
                )
            WHERE
                attempt_count >= max_attempts
                AND (
                    (status = 'pending' AND available_at <= NOW())
                    OR
                    (status = 'processing' AND locked_until <= NOW())
                )
        `);

        const result = await client.query<ClaimedOutboxEvent>(
            `
            WITH candidates AS (
                SELECT id
                FROM job_outbox
                WHERE
                    (
                        (
                            status = 'pending'
                            AND available_at <= NOW()
                        )
                        OR
                        (
                            status = 'processing'
                            AND locked_until <= NOW()
                        )
                )
                    AND attempt_count < max_attempts
                ORDER BY available_at ASC, created_at ASC
                LIMIT $1
                FOR UPDATE SKIP LOCKED
            )
            UPDATE job_outbox AS outbox
            SET
                status = 'processing',
                locked_by = $2,
                locked_until = NOW() + ($3 * INTERVAL '1 millisecond'),
                attempt_count = outbox.attempt_count + 1
            FROM candidates
            WHERE outbox.id = candidates.id
            RETURNING
                outbox.id,
                outbox.knowledge_space_id,
                outbox.ingestion_job_id,
                outbox.attempt_count,
                outbox.max_attempts
            `,
            [BATCH_SIZE, dispatcherId, LOCK_DURATION_MS],
        );

        await client.query('COMMIT');

        return result.rows;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}


async function dispatchClaimedEvent(
    event: ClaimedOutboxEvent,
): Promise<void> {
    // Phase 1: Publish to BullMQ.
    try {
        await ingestionQueue.add(
            'process-document',
            { ingestionJobId: event.ingestion_job_id },
            {
                jobId: `ingestion-${event.ingestion_job_id}-delivery-${event.attempt_count}`,
            },
        );
    } catch (error) {
        const errorMessage = (
            error instanceof Error ? error.message : String(error)
        ).slice(0, 10_000);

        const retryDelay = Math.min(
            2 ** event.attempt_count * 1000,
            MAX_RETRY_DELAY_MS,
        );

        const result = await pool.query(
            `
            UPDATE job_outbox
            SET
                status = CASE
                    WHEN attempt_count >= max_attempts THEN 'dead'
                    ELSE 'pending'
                END,
                available_at = NOW() + ($3 * INTERVAL '1 millisecond'),
                locked_by = NULL,
                locked_until = NULL,
                last_error = $4
            WHERE id = $1
              AND status = 'processing'
              AND locked_by = $2
            `,
            [event.id, dispatcherId, retryDelay, errorMessage],
        );

        if (result.rowCount === 0) {
            logger.warn(
                { outboxId: event.id },
                'Could not update failed outbox event: ownership changed',
            );
            return;
        }

        logger.error(
            {
                outboxId: event.id,
                attempt: event.attempt_count,
                maxAttempts: event.max_attempts,
                error: errorMessage,
            },
            'Failed to publish ingestion event',
        );

        return;
    }

    // Phase 2: Mark published only after BullMQ accepts the job.
    try {
        const result = await pool.query(
            `
            UPDATE job_outbox
            SET
                status = 'published',
                published_at = NOW(),
                locked_by = NULL,
                locked_until = NULL,
                last_error = NULL
            WHERE id = $1
              AND status = 'processing'
              AND locked_by = $2
            `,
            [event.id, dispatcherId],
        );

        if (result.rowCount === 0) {
            logger.warn(
                { outboxId: event.id },
                'Outbox ownership changed before marking published',
            );
        }
    } catch (error) {
        // Do not reset to pending: BullMQ may already contain the job.
        // The lease will expire and the stable job ID protects delivery.
        logger.error(
            { err: error, outboxId: event.id },
            'Job published but outbox status update failed',
        );
    }
}


export async function dispatchOutboxBatch(): Promise<number> {
    const events = await claimOutboxEvents();

    await Promise.all(events.map(dispatchClaimedEvent));

    return events.length;
}
