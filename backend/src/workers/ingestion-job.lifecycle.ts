
import { pool } from '../db/pool.js';

export interface WorkerOwnership {
    ingestionJobId: string;
    workerId: string;
}

export interface JobFailure {
    code: string;
    message: string;
    retryDelayMs: number;
}

export class IngestionJobLifecycle {
    /**
     * Marks ingestion complete and activates this document version.
     * All changes happen in one PostgreSQL transaction.
     */

    async complete(
        ownership: WorkerOwnership,
    ): Promise<boolean> {
        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            const jobResult = await client.query<{
                knowledge_space_id: string;
                document_version_id: string;
            }>(
                `
            UPDATE ingestion_jobs
            SET
                status = 'completed',
                completed_at = NOW(),
                worker_id = NULL,
                lease_expires_at = NULL,
                error_code = NULL,
                error_message = NULL,
                updated_at = NOW()
            WHERE
                id = $1
                AND status = 'processing'
                AND worker_id = $2
                AND lease_expires_at > NOW()
            RETURNING knowledge_space_id, document_version_id
            `,
                [ownership.ingestionJobId, ownership.workerId],
            );

            const job = jobResult.rows[0];

            if (!job) {
                await client.query('ROLLBACK');
                return false;
            }

            const versionResult = await client.query<{
                id: string;
                document_id: string;
                version_number: number;
                status: string;
            }>(
                `
            SELECT id, document_id, version_number, status
            FROM document_versions
            WHERE id = $1 AND knowledge_space_id = $2
            FOR UPDATE
            `,
                [job.document_version_id, job.knowledge_space_id],
            );

            const version = versionResult.rows[0];

            if (!version) {
                throw new Error('Document version not found during completion');
            }

            const documentResult = await client.query<{ status: string }>(
                `
            SELECT status
            FROM documents
            WHERE id = $1 AND knowledge_space_id = $2
            FOR UPDATE
            `,
                [version.document_id, job.knowledge_space_id],
            );

            if (documentResult.rows[0]?.status !== 'active') {
                throw new Error('Document is no longer active');
            }

            const latestResult = await client.query<{ version_number: number }>(
                `
            SELECT MAX(version_number) AS version_number
            FROM document_versions
            WHERE document_id = $1 AND knowledge_space_id = $2
            `,
                [version.document_id, job.knowledge_space_id],
            );

            const latestVersionNumber = Number(
                latestResult.rows[0]?.version_number,
            );

            if (version.version_number < latestVersionNumber) {
                await client.query(
                    `
                UPDATE document_versions
                SET
                    status = 'superseded',
                    is_current = FALSE,
                    updated_at = NOW()
                WHERE id = $1
                  AND knowledge_space_id = $2
                `,
                    [version.id, job.knowledge_space_id],
                );

                await client.query('COMMIT');
                return true;
            }

            await client.query(
                `
            UPDATE document_versions
            SET
                is_current = FALSE,
                status = 'superseded',
                updated_at = NOW()
            WHERE
                knowledge_space_id = $1
                AND document_id = $2
                AND is_current = TRUE
                AND id <> $3
            `,
                [
                    job.knowledge_space_id,
                    version.document_id,
                    job.document_version_id,
                ],
            );

            const activated = await client.query(
                `
            UPDATE document_versions
            SET
                status = 'ready',
                is_current = TRUE,
                updated_at = NOW()
            WHERE
                id = $1
                AND knowledge_space_id = $2
                AND status = 'processing'
            `,
                [job.document_version_id, job.knowledge_space_id],
            );

            if (activated.rowCount !== 1) {
                throw new Error('Could not activate document version');
            }

            await client.query('COMMIT');
            return true;
        } catch (error) {
            try {
                await client.query('ROLLBACK');
            } catch {
                // Preserve the original error.
            }

            throw error;
        } finally {
            client.release();
        }
    }


    /**
     * Schedules another attempt or permanently fails the job.
     * The update is fenced by worker ownership.
     */
    async fail(
        ownership: WorkerOwnership,
        failure: JobFailure,
    ): Promise<'retry' | 'failed' | 'lost'> {
        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            const result = await client.query<{
                knowledge_space_id: string;
                document_version_id: string;
                attempt_count: number;
                max_attempts: number;
            }>(
                `
                SELECT
                    knowledge_space_id,
                    document_version_id,
                    attempt_count,
                    max_attempts
                FROM ingestion_jobs
                WHERE
                    id = $1
                    AND status = 'processing'
                    AND worker_id = $2
                    AND lease_expires_at > NOW()
                FOR UPDATE
                `,
                [ownership.ingestionJobId, ownership.workerId],
            );

            const job = result.rows[0];

            if (!job) {
                await client.query('ROLLBACK');
                return 'lost';
            }

            const canRetry = job.attempt_count < job.max_attempts;
            const nextStatus = canRetry ? 'queued' : 'failed';

            await client.query(
                `
                UPDATE ingestion_jobs
                SET
                    status = $2::varchar,
                    available_at = CASE
                        WHEN $2::varchar = 'queued'
                        THEN NOW() + ($3 * INTERVAL '1 millisecond')
                        ELSE available_at
                    END,
                    completed_at = NULL,
                    worker_id = NULL,
                    lease_expires_at = NULL,
                    error_code = $4,
                    error_message = $5,
                    updated_at = NOW()
                WHERE id = $1
                `,
                [
                    ownership.ingestionJobId,
                    nextStatus,
                    failure.retryDelayMs,
                    failure.code.slice(0, 100),
                    failure.message,
                ],
            );

            if (!canRetry) {
                await client.query(
                    `
                    UPDATE document_versions
                    SET
                        status = 'failed',
                        is_current = FALSE,
                        updated_at = NOW()
                    WHERE
                        id = $1
                        AND knowledge_space_id = $2
                        AND status = 'processing'
                        AND is_current = FALSE
                    `,
                    [job.document_version_id, job.knowledge_space_id],
                );
            } else {
                await client.query(
                    `
                    UPDATE document_versions
                    SET
                        status = 'pending',
                        updated_at = NOW()
                    WHERE
                        id = $1
                        AND knowledge_space_id = $2
                        AND status = 'processing'
                        AND is_current = FALSE
                    `,
                    [job.document_version_id, job.knowledge_space_id],
                );
            }

            if (canRetry) {
                const outboxResult = await client.query(
                    `
                    UPDATE job_outbox
                    SET
                        status = 'pending',
                        available_at =
                            NOW() + ($3 * INTERVAL '1 millisecond'),
                        published_at = NULL,
                        last_error = NULL,
                        updated_at = NOW()
                    WHERE
                        knowledge_space_id = $1
                        AND ingestion_job_id = $2
                        AND event_type = 'ingestion.requested'
                        AND status = 'published'
                    `,
                    [
                        job.knowledge_space_id,
                        ownership.ingestionJobId,
                        failure.retryDelayMs,
                    ],
                );

                if (outboxResult.rowCount !== 1) {
                    throw new Error(
                        'Could not reschedule ingestion outbox event',
                    );
                }
            }

            await client.query('COMMIT');

            return canRetry ? 'retry' : 'failed';
        } catch (error) {
            try {
                await client.query('ROLLBACK');
            } catch {
                // Preserve the original error.
            }

            throw error;
        } finally {
            client.release();
        }
    }
}

export const ingestionJobLifecycle = new IngestionJobLifecycle();
