
import { pool } from '../db/pool.js';

const RECOVERY_BATCH_SIZE = 50;
const RETRY_DELAY_MS = 2_000;

export interface RecoveryResult {
    recovered: number;
    failed: number;
}

export class IngestionJobRecovery {
    async recoverExpiredJobs(): Promise<RecoveryResult> {
        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            const expiredResult = await client.query<{
                id: string;
                knowledge_space_id: string;
                document_version_id: string;
                attempt_count: number;
                max_attempts: number;
            }>(
                `
                SELECT
                    id,
                    knowledge_space_id,
                    document_version_id,
                    attempt_count,
                    max_attempts
                FROM ingestion_jobs
                WHERE
                    status = 'processing'
                    AND lease_expires_at <= NOW()
                ORDER BY lease_expires_at ASC
                LIMIT $1
                FOR UPDATE SKIP LOCKED
                `,
                [RECOVERY_BATCH_SIZE],
            );

            let recovered = 0;
            let failed = 0;

            for (const job of expiredResult.rows) {
                const canRetry = job.attempt_count < job.max_attempts;

                if (canRetry) {
                    await client.query(
                        `
                        UPDATE ingestion_jobs
                        SET
                            status = 'queued',
                            available_at =
                                NOW() + ($2 * INTERVAL '1 millisecond'),
                            worker_id = NULL,
                            lease_expires_at = NULL,
                            error_code = 'WORKER_LEASE_EXPIRED',
                            error_message =
                                'Previous worker lease expired; job scheduled for recovery',
                            updated_at = NOW()
                        WHERE id = $1
                        `,
                        [job.id, RETRY_DELAY_MS],
                    );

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

                    // Re-publish only events already confirmed as published.
                    // An event currently being dispatched remains under
                    // the dispatcher's own lease.
                    await client.query(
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
                        [job.knowledge_space_id, job.id, RETRY_DELAY_MS],
                    );

                    recovered++;
                } else {
                    await client.query(
                        `
                        UPDATE ingestion_jobs
                        SET
                            status = 'failed',
                            worker_id = NULL,
                            lease_expires_at = NULL,
                            error_code = 'MAX_ATTEMPTS_EXCEEDED',
                            error_message =
                                'Worker lease expired after maximum processing attempts',
                            updated_at = NOW()
                        WHERE id = $1
                        `,
                        [job.id],
                    );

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

                    failed++;
                }
            }

            await client.query('COMMIT');

            return { recovered, failed };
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

export const ingestionJobRecovery = new IngestionJobRecovery();
