
import type { PoolClient } from 'pg';
import { pool } from '../db/pool.js';

const DEFAULT_LEASE_MS = 30_000;

export interface ClaimedIngestionJob {
    id: string;
    knowledgeSpaceId: string;
    documentVersionId: string;
    documentId: string;
    documentTitle: string;
    attemptCount: number;
    maxAttempts: number;
    storageKey: string;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
    checksumSha256: string;
}

export class IngestionJobRepository {
    /**
     * Atomically claims a queued job or takes over a job
     * whose previous worker lease has expired.
     */
    async claim(
        ingestionJobId: string,
        workerId: string,
        leaseMs = DEFAULT_LEASE_MS,
    ): Promise<ClaimedIngestionJob | null> {
        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            const claimResult = await client.query<{
                id: string;
                knowledge_space_id: string;
                document_version_id: string;
                document_id: string;
                document_title: string;
                attempt_count: number;
                max_attempts: number;
            }>(
                `
                UPDATE ingestion_jobs AS job
                SET
                    status = 'processing',
                    attempt_count = job.attempt_count + 1,
                    started_at = COALESCE(job.started_at, NOW()),
                    worker_id = $2,
                    lease_expires_at =
                        NOW() + ($3 * INTERVAL '1 millisecond'),
                    error_code = NULL,
                    error_message = NULL,
                    updated_at = NOW()
                FROM document_versions AS version
                JOIN documents AS document
                    ON document.knowledge_space_id = version.knowledge_space_id
                    AND document.id = version.document_id
                WHERE
                    job.id = $1
                    AND job.knowledge_space_id = version.knowledge_space_id
                    AND job.document_version_id = version.id
                    AND document.status = 'active'
                    AND version.status IN ('pending', 'processing')
                    AND job.attempt_count < job.max_attempts
                    AND (
                        (
                            job.status = 'queued'
                            AND job.available_at <= NOW()
                        )
                        OR
                        (
                            job.status = 'processing'
                            AND job.lease_expires_at <= NOW()
                        )
                    )
                RETURNING
                    job.id,
                    job.knowledge_space_id,
                    job.document_version_id,
                    version.document_id,
                    document.title AS document_title,
                    job.attempt_count,
                    job.max_attempts
                `,
                [ingestionJobId, workerId, leaseMs],
            );

            const claimed = claimResult.rows[0];

            if (!claimed) {
                await client.query('COMMIT');
                return null;
            }

            await client.query(
                `
                UPDATE document_versions
                SET
                    status = 'processing',
                    updated_at = NOW()
                WHERE
                    id = $1
                    AND knowledge_space_id = $2
                    AND status IN ('pending', 'processing')
                `,
                [claimed.document_version_id, claimed.knowledge_space_id],
            );

            const metadataResult = await client.query<{
                storage_key: string;
                original_filename: string;
                mime_type: string;
                file_size_bytes: string | number;
                checksum_sha256: string;
            }>(
                `
                SELECT
                    storage_key,
                    original_filename,
                    mime_type,
                    file_size_bytes,
                    checksum_sha256
                FROM document_versions
                WHERE
                    id = $1
                    AND knowledge_space_id = $2
                `,
                [claimed.document_version_id, claimed.knowledge_space_id],
            );

            const metadata = metadataResult.rows[0];

            if (!metadata) {
                throw new Error('Claimed document version metadata not found');
            }

            await client.query('COMMIT');

            return {
                id: claimed.id,
                knowledgeSpaceId: claimed.knowledge_space_id,
                documentVersionId: claimed.document_version_id,
                documentId: claimed.document_id,
                documentTitle: claimed.document_title,
                attemptCount: claimed.attempt_count,
                maxAttempts: claimed.max_attempts,
                storageKey: metadata.storage_key,
                originalFilename: metadata.original_filename,
                mimeType: metadata.mime_type,
                fileSizeBytes: Number(metadata.file_size_bytes),
                checksumSha256: metadata.checksum_sha256,
            };
        } catch (error) {
            await this.rollback(client);
            throw error;
        } finally {
            client.release();
        }
    }

    /**
     * Extends the lease only if this worker still owns the job.
     */
    async heartbeat(
        ingestionJobId: string,
        workerId: string,
        leaseMs = DEFAULT_LEASE_MS,
    ): Promise<boolean> {
        const result = await pool.query(
            `
            UPDATE ingestion_jobs
            SET
                lease_expires_at =
                    NOW() + ($3 * INTERVAL '1 millisecond'),
                updated_at = NOW()
            WHERE
                id = $1
                AND status = 'processing'
                AND worker_id = $2
                AND lease_expires_at > NOW()
            `,
            [ingestionJobId, workerId, leaseMs],
        );

        return result.rowCount === 1;
    }

    private async rollback(client: PoolClient): Promise<void> {
        try {
            await client.query('ROLLBACK');
        } catch {
            // Preserve the original error.
        }
    }
}

export const ingestionJobRepository = new IngestionJobRepository();
