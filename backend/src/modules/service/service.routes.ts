import { env } from '../../config/env.js';
import { Router } from 'express';
import { pool } from '../../db/pool.js';
import { documentStorage } from '../../storage/document-storage-provider.js';
import { requireServiceAuth } from '../auth/service-auth.middleware.js';
import { ApiError } from '../../utils/api-error.js';
import { logger } from '../../config/logger.js';
import { redis } from '../../db/redis.js';
import { randomUUID, createHash } from 'node:crypto';
import { documentRateLimit, aiRateLimit } from '../../middleware/security.js';
import { getGoogleIdentityToken } from '../../utils/google-cloud-auth.js';

export const serviceRouter = Router();

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const AI_STREAM_TIMEOUT_MS = 120_000;
const ANSWER_CACHE_TTL_SECONDS = 300;


type SiteContext = {
    site_name: string;
    site_description: string;
    tagline: string;
    current_page?: string;
    current_page_title?: string;
};

function createSiteContext(
    knowledgeSpaceSlug: 'portfolio' | 'inkline',
    body: Record<string, unknown>,
): SiteContext {
    const profiles = {
        inkline: {
            site_name: 'Inkline',
            site_description:
                'A publishing platform for articles, ideas, stories, and written content.',
            tagline: 'Ideas worth your time. Stories worth remembering.',
        },
        portfolio: {
            site_name: 'Personal Portfolio',
            site_description:
                'A personal portfolio showcasing software development projects, technical skills, and engineering work.',
            tagline: 'Software development and engineering projects.',
        },
    };

    const context: SiteContext = { ...profiles[knowledgeSpaceSlug] };

    const currentPage = body.currentPage;
    const currentPageTitle = body.currentPageTitle;

    if (typeof currentPage === 'string' && currentPage.length <= 500) {
        context.current_page = currentPage.trim();
    }

    if (
        typeof currentPageTitle === 'string' &&
        currentPageTitle.length <= 200
    ) {
        context.current_page_title = currentPageTitle.trim();
    }

    return context;
}

function createAnswerCacheKey(input: {
    knowledgeSpaceId: string;
    versionIds: string[];
    query: string;
    limit: number;
    candidateLimit: number;
    siteContext: SiteContext;
}): string {
    const normalized = input.query.trim().toLowerCase().replace(/\s+/g, ' ');

    const hash = createHash('sha256')
        .update(JSON.stringify({
            knowledgeSpaceId: input.knowledgeSpaceId,
            versionIds: [...input.versionIds].sort(),
            query: normalized,
            limit: input.limit,
            candidateLimit: input.candidateLimit,
            siteContext: input.siteContext,
        }))
        .digest('hex');

    return `rag:answer:${hash}`;
}


const ALLOWED_MIME_TYPES = new Set([
    'application/pdf',
    'text/plain',
    'text/markdown',
    'text/html',
    'text/csv',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

function requiredHeader(
    value: string | string[] | undefined,
    headerName: string,
): string {
    const normalized = Array.isArray(value) ? value[0]?.trim() : value?.trim();

    if (
        !normalized ||
        normalized.length > 255 ||
        /[\u0000-\u001f\u007f]/.test(normalized)
    ) {
        throw new ApiError(
            400,
            'INVALID_UPLOAD_METADATA',
            `A valid ${headerName} header is required`,
        );
    }

    return normalized;
}

serviceRouter.get('/identity', requireServiceAuth, (req, res) => {
    const identity = req.serviceIdentity;

    if (!identity) {
        throw new ApiError(
            401,
            'IDENTITY_MISSING',
            'Service identity could not be resolved',
        );
    }

    res.status(200).json({
        success: true,
        data: {
            credentialName: identity.credentialName,
            knowledgeSpace: identity.knowledgeSpaceSlug,
            knowledgeSpaceId: identity.knowledgeSpaceId,
        },
    });
});

serviceRouter.post('/documents', requireServiceAuth, documentRateLimit, async (req, res) => {
    const identity = req.serviceIdentity;

    if (!identity) {
        throw new ApiError(
            401,
            'IDENTITY_MISSING',
            'Service identity could not be resolved',
        );
    }

    const contentLengthHeader = req.headers['content-length'];
    const contentLength = Number(contentLengthHeader);

    if (
        !contentLengthHeader ||
        !Number.isSafeInteger(contentLength) ||
        contentLength <= 0
    ) {
        throw new ApiError(
            411,
            'CONTENT_LENGTH_REQUIRED',
            'A valid Content-Length header is required',
        );
    }

    if (contentLength > MAX_DOCUMENT_BYTES) {
        throw new ApiError(
            413,
            'DOCUMENT_TOO_LARGE',
            'Document must not exceed 10 MB',
        );
    }

    const filename = requiredHeader(
        req.headers['x-filename'],
        'X-Filename',
    );

    if (filename.includes('/') || filename.includes('\\')) {
        throw new ApiError(
            400,
            'INVALID_FILENAME',
            'Filename must not contain path separators',
        );
    }

    const title = requiredHeader(
        req.headers['x-document-title'],
        'X-Document-Title',
    );

    const rawDescription = req.headers['x-document-description'];
    const descriptionValue = Array.isArray(rawDescription)
        ? rawDescription[0]
        : rawDescription;

    const description = descriptionValue?.trim() || null;

    if (description && description.length > 2000) {
        throw new ApiError(
            400,
            'INVALID_DESCRIPTION',
            'Description must not exceed 2000 characters',
        );
    }

    const mimeType = req.headers['content-type']
        ?.split(';')[0]
        ?.trim()
        .toLowerCase();

    if (!mimeType || !ALLOWED_MIME_TYPES.has(mimeType)) {
        throw new ApiError(
            415,
            'UNSUPPORTED_DOCUMENT_TYPE',
            'This document type is not supported',
        );
    }

    const documentId = randomUUID();
    const versionId = randomUUID();
    const ingestionJobId = randomUUID();
    const outboxId = randomUUID();

    const storageKey = `${identity.knowledgeSpaceId}/${randomUUID()}`;
    let fileStored = false;

    try {
        const stored = await documentStorage.write(
            storageKey,
            req,
            MAX_DOCUMENT_BYTES,
            mimeType,
        );

        fileStored = true;

        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            await client.query(
                `INSERT INTO documents (
                    id,
                    title,
                    description,
                    status,
                    knowledge_space_id
                )
                VALUES ($1, $2, $3, 'active', $4)`,
                [
                    documentId,
                    title,
                    description,
                    identity.knowledgeSpaceId,
                ],
            );

            await client.query(
                `INSERT INTO document_versions (
                    id,
                    document_id,
                    version_number,
                    original_filename,
                    storage_key,
                    mime_type,
                    file_size_bytes,
                    checksum_sha256,
                    status,
                    is_current,
                    knowledge_space_id
                )
                VALUES ($1, $2, 1, $3, $4, $5, $6, $7, 'pending', false, $8)`,
                [
                    versionId,
                    documentId,
                    filename,
                    storageKey,
                    mimeType,
                    stored.fileSizeBytes,
                    stored.checksumSha256,
                    identity.knowledgeSpaceId,
                ],
            );

            await client.query(
                `INSERT INTO ingestion_jobs (
                    id,
                    document_version_id,
                    status,
                    attempt_count,
                    max_attempts,
                    available_at,
                    knowledge_space_id
                )
                VALUES ($1, $2, 'queued', 0, 3, NOW(), $3)`,
                [
                    ingestionJobId,
                    versionId,
                    identity.knowledgeSpaceId,
                ],
            );

            await client.query(
                `INSERT INTO job_outbox (
                    id,
                    ingestion_job_id,
                    event_type,
                    status,
                    attempt_count,
                    max_attempts,
                    available_at,
                    knowledge_space_id
                )
                VALUES ($1, $2, 'ingestion.requested', 'pending', 0, 20, NOW(), $3)`,
                [
                    outboxId,
                    ingestionJobId,
                    identity.knowledgeSpaceId,
                ],
            );

            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }

        res.status(202).json({
            success: true,
            message: 'Document accepted for ingestion',
            data: {
                documentId,
                versionId,
                ingestionJobId,
                knowledgeSpace: identity.knowledgeSpaceSlug,
                status: 'queued',
                fileSizeBytes: stored.fileSizeBytes,
                checksumSha256: stored.checksumSha256,
            },
        });
    } catch (error) {
        if (fileStored) {
            try {
                await documentStorage.delete(storageKey);
            } catch (cleanupError) {
                logger.error(
                    { err: cleanupError, storageKey },
                    'Failed to clean up document after upload failure',
                );
            }
        }

        if (error instanceof Error && error.message === 'DOCUMENT_TOO_LARGE') {
            throw new ApiError(
                413,
                'DOCUMENT_TOO_LARGE',
                'Document must not exceed 10 MB',
            );
        }

        if (error instanceof Error && error.message === 'DOCUMENT_EMPTY') {
            throw new ApiError(
                400,
                'EMPTY_DOCUMENT',
                'Uploaded document is empty',
            );
        }

        throw error;
    }
});



serviceRouter.post('/documents/sync', requireServiceAuth, documentRateLimit, async (req, res) => {
    const identity = req.serviceIdentity;

    if (!identity) {
        throw new ApiError(401, 'IDENTITY_MISSING', 'Service identity could not be resolved');
    }

    const sourceSystem = requiredHeader(req.headers['x-source-system'], 'X-Source-System');
    const sourceId = requiredHeader(req.headers['x-source-id'], 'X-Source-ID');

    if (sourceSystem !== identity.knowledgeSpaceSlug) {
        throw new ApiError(403, 'SOURCE_SYSTEM_MISMATCH', 'Source system must match the authenticated knowledge space');
    }

    const contentLength = Number(req.headers['content-length']);

    if (!req.headers['content-length'] || !Number.isSafeInteger(contentLength) || contentLength <= 0) {
        throw new ApiError(411, 'CONTENT_LENGTH_REQUIRED', 'A valid Content-Length header is required');
    }

    if (contentLength > MAX_DOCUMENT_BYTES) {
        throw new ApiError(413, 'DOCUMENT_TOO_LARGE', 'Document must not exceed 10 MB');
    }

    const filename = requiredHeader(req.headers['x-filename'], 'X-Filename');

    if (filename.includes('/') || filename.includes('\\')) {
        throw new ApiError(400, 'INVALID_FILENAME', 'Filename must not contain path separators');
    }

    const title = requiredHeader(req.headers['x-document-title'], 'X-Document-Title');
    const descriptionHeader = req.headers['x-document-description'];
    const descriptionValue = Array.isArray(descriptionHeader) ? descriptionHeader[0] : descriptionHeader;
    const description = descriptionValue?.trim() || null;

    if (description && description.length > 2000) {
        throw new ApiError(400, 'INVALID_DESCRIPTION', 'Description must not exceed 2000 characters');
    }

    const mimeType = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();

    if (!mimeType || !ALLOWED_MIME_TYPES.has(mimeType)) {
        throw new ApiError(415, 'UNSUPPORTED_DOCUMENT_TYPE', 'This document type is not supported');
    }

    const storageKey = `${identity.knowledgeSpaceId}/${randomUUID()}`;
    let fileStored = false;
    let result: {
        documentId: string;
        versionId: string | null;
        ingestionJobId: string | null;
        versionNumber: number | null;
        duplicate: boolean;
    } | undefined;

    try {
        const stored = await documentStorage.write(storageKey, req, MAX_DOCUMENT_BYTES, mimeType);
        fileStored = true;

        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            // Serialize sync requests for this source article, including first creation.
            await client.query(
                `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
                [`${identity.knowledgeSpaceId}:${sourceSystem}:${sourceId}`],
            );

            const found = await client.query<{ id: string }>(
                `SELECT id FROM documents
                 WHERE knowledge_space_id = $1
                   AND source_system = $2
                   AND source_id = $3
                 FOR UPDATE`,
                [identity.knowledgeSpaceId, sourceSystem, sourceId],
            );

            let documentId = found.rows[0]?.id;

            if (!documentId) {
                documentId = randomUUID();

                await client.query(
                    `INSERT INTO documents (
                        id, title, description, status,
                        knowledge_space_id, source_system, source_id
                    ) VALUES ($1, $2, $3, 'active', $4, $5, $6)`,
                    [documentId, title, description, identity.knowledgeSpaceId, sourceSystem, sourceId],
                );
            } else {
                await client.query(
                    `UPDATE documents
                     SET title = $3, description = $4, status = 'active', updated_at = NOW()
                     WHERE id = $1 AND knowledge_space_id = $2`,
                    [documentId, identity.knowledgeSpaceId, title, description],
                );
            }

            const latest = await client.query<{
                version_number: number;
                checksum_sha256: string;
                status: string;
            }>(
                `SELECT version_number, checksum_sha256, status
                 FROM document_versions
                 WHERE document_id = $1 AND knowledge_space_id = $2
                 ORDER BY version_number DESC
                 LIMIT 1`,
                [documentId, identity.knowledgeSpaceId],
            );

            const previous = latest.rows[0];

            // A retry with unchanged content must not create another version.
            if (
                previous &&
                previous.checksum_sha256 === stored.checksumSha256 &&
                ['pending', 'processing', 'ready'].includes(previous.status)
            ) {
                result = {
                    documentId,
                    versionId: null,
                    ingestionJobId: null,
                    versionNumber: previous.version_number,
                    duplicate: true,
                };
            } else {
                const versionId = randomUUID();
                const ingestionJobId = randomUUID();
                const outboxId = randomUUID();
                const versionNumber = previous ? previous.version_number + 1 : 1;

                await client.query(
                    `INSERT INTO document_versions (
                        id, document_id, version_number, original_filename,
                        storage_key, mime_type, file_size_bytes,
                        checksum_sha256, status, is_current, knowledge_space_id
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', false, $9)`,
                    [
                        versionId, documentId, versionNumber, filename,
                        storageKey, mimeType, stored.fileSizeBytes,
                        stored.checksumSha256, identity.knowledgeSpaceId,
                    ],
                );

                await client.query(
                    `INSERT INTO ingestion_jobs (
                        id, document_version_id, status, attempt_count,
                        max_attempts, available_at, knowledge_space_id
                    ) VALUES ($1, $2, 'queued', 0, 3, NOW(), $3)`,
                    [ingestionJobId, versionId, identity.knowledgeSpaceId],
                );

                await client.query(
                    `INSERT INTO job_outbox (
                        id, ingestion_job_id, event_type, status,
                        attempt_count, max_attempts, available_at, knowledge_space_id
                    ) VALUES ($1, $2, 'ingestion.requested', 'pending', 0, 20, NOW(), $3)`,
                    [outboxId, ingestionJobId, identity.knowledgeSpaceId],
                );

                result = {
                    documentId,
                    versionId,
                    ingestionJobId,
                    versionNumber,
                    duplicate: false,
                };
            }

            await client.query('COMMIT');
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

        if (result.duplicate) {
            try {
                await documentStorage.delete(storageKey);
                fileStored = false;
            } catch (cleanupError) {
                logger.error({ err: cleanupError, storageKey }, 'Failed to clean up duplicate sync upload');
            }
        }

        res.status(result.duplicate ? 200 : 202).json({
            success: true,
            message: result.duplicate ? 'Document content is already synchronized' : 'Document accepted for ingestion',
            data: {
                ...result,
                knowledgeSpace: identity.knowledgeSpaceSlug,
                status: result.duplicate ? 'unchanged' : 'queued',
            },
        });
    } catch (error) {
        if (fileStored) {
            try {
                await documentStorage.delete(storageKey);
            } catch (cleanupError) {
                logger.error({ err: cleanupError, storageKey }, 'Failed to clean up document after sync failure');
            }
        }

        if (error instanceof Error && error.message === 'DOCUMENT_TOO_LARGE') {
            throw new ApiError(413, 'DOCUMENT_TOO_LARGE', 'Document must not exceed 10 MB');
        }

        if (error instanceof Error && error.message === 'DOCUMENT_EMPTY') {
            throw new ApiError(400, 'EMPTY_DOCUMENT', 'Uploaded document is empty');
        }

        throw error;
    }
});



serviceRouter.patch(
    '/documents/source/:sourceSystem/:sourceId/status',
    requireServiceAuth,
    async (req, res) => {
        const identity = req.serviceIdentity;

        if (!identity) {
            throw new ApiError(401, 'IDENTITY_MISSING', 'Service identity could not be resolved');
        }

        const sourceSystem = req.params.sourceSystem;
        const sourceId = req.params.sourceId;

        if (
            typeof sourceSystem !== 'string' ||
            typeof sourceId !== 'string' ||
            sourceSystem !== identity.knowledgeSpaceSlug ||
            !sourceId.trim() ||
            sourceId.length > 255
        ) {
            throw new ApiError(400, 'INVALID_SOURCE_IDENTITY', 'Invalid source identity');
        }

        const status = req.body?.status;

        if (status !== 'active' && status !== 'archived') {
            throw new ApiError(400, 'INVALID_DOCUMENT_STATUS', 'Status must be active or archived');
        }

        const result = await pool.query(
            `
            UPDATE documents
            SET status = $4, updated_at = NOW()
            WHERE knowledge_space_id = $1
              AND source_system = $2
              AND source_id = $3
            RETURNING id
            `,
            [identity.knowledgeSpaceId, sourceSystem, sourceId, status],
        );

        if (result.rowCount === 0) {
            throw new ApiError(404, 'SOURCE_DOCUMENT_NOT_FOUND', 'Source document not found');
        }

        res.status(200).json({
            success: true,
            message: `Document ${status}`,
            data: {
                documentId: result.rows[0].id,
                status,
                knowledgeSpace: identity.knowledgeSpaceSlug,
            },
        });
    },
);



// Retrieve only chunks belonging to currently active document versions.


serviceRouter.delete(
    '/documents/:documentId',
    requireServiceAuth,
    documentRateLimit,
    async (req, res) => {
        const identity = req.serviceIdentity;

        if (!identity) {
            throw new ApiError(401, 'IDENTITY_MISSING', 'Service identity could not be resolved');
        }

        const documentId = req.params.documentId;

        if (
            typeof documentId !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(documentId)
        ) {
            throw new ApiError(400, 'INVALID_DOCUMENT_ID', 'A valid document ID is required');
        }

        // Archive first so the ingestion worker cannot claim new jobs.
        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            const documentResult = await client.query<{ id: string }>(
                `SELECT id
                 FROM documents
                 WHERE id = $1 AND knowledge_space_id = $2
                 FOR UPDATE`,
                [documentId, identity.knowledgeSpaceId],
            );

            if (!documentResult.rows[0]) {
                throw new ApiError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
            }

            await client.query(
                `UPDATE documents
                 SET status = 'archived', updated_at = NOW()
                 WHERE id = $1 AND knowledge_space_id = $2`,
                [documentId, identity.knowledgeSpaceId],
            );

            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }

        // Allow an already-running ingestion attempt to finish or fail.
        const deadline = Date.now() + 30_000;

        while (true) {
            const activeJob = await pool.query(
                `SELECT 1
                 FROM ingestion_jobs j
                 JOIN document_versions v
                   ON v.id = j.document_version_id
                  AND v.knowledge_space_id = j.knowledge_space_id
                 WHERE v.document_id = $1
                   AND j.knowledge_space_id = $2
                   AND j.status = 'processing'
                 LIMIT 1`,
                [documentId, identity.knowledgeSpaceId],
            );

            if (activeJob.rowCount === 0) {
                break;
            }

            if (Date.now() >= deadline) {
                throw new ApiError(
                    409,
                    'DOCUMENT_INGESTION_IN_PROGRESS',
                    'Document is archived, but ingestion is still running. Retry deletion shortly.',
                );
            }

            await new Promise((resolve) => setTimeout(resolve, 500));
        }

        // Delete vectors before deleting relational metadata.
        // Delete vectors before deleting relational metadata.
        try {
            const identityToken = await getGoogleIdentityToken(env.AI_SERVICE_URL);

            const response = await fetch(
                `${env.AI_SERVICE_URL.replace(/\/+$/, '')}/internal/v1/documents/delete`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${identityToken}`,
                        'X-AI-Service-Key': env.AI_SERVICE_API_KEY,
                    },
                    body: JSON.stringify({
                        knowledge_space_id: identity.knowledgeSpaceId,
                        document_id: documentId,
                    }),
                    signal: AbortSignal.timeout(30_000),
                },
            );

            if (!response.ok) {
                logger.error(
                    { status: response.status, documentId },
                    'AI service vector deletion failed',
                );

                throw new ApiError(
                    502,
                    'VECTOR_DELETE_FAILED',
                    'Could not delete document vectors. Retry deletion.',
                );
            }
        } catch (error) {
            if (error instanceof ApiError) throw error;

            logger.error({ err: error, documentId }, 'AI service deletion request failed');

            throw new ApiError(
                502,
                'VECTOR_DELETE_FAILED',
                'Could not reach the AI service. Retry deletion.',
            );
        }

        // Delete every stored version, not only the latest version.
        const versions = await pool.query<{ storage_key: string }>(
            `SELECT storage_key
             FROM document_versions
             WHERE document_id = $1
               AND knowledge_space_id = $2`,
            [documentId, identity.knowledgeSpaceId],
        );

        try {
            for (const version of versions.rows) {
                await documentStorage.delete(version.storage_key);
            }
        } catch (error) {
            logger.error({ err: error, documentId }, 'Document storage cleanup failed');
            throw new ApiError(
                502,
                'DOCUMENT_STORAGE_DELETE_FAILED',
                'Document vectors were removed, but storage cleanup failed. Retry deletion.',
            );
        }

        // Foreign-key cascades remove versions, chunks, jobs and outbox records.
        const deleted = await pool.query(
            `DELETE FROM documents
             WHERE id = $1
               AND knowledge_space_id = $2
               AND status = 'archived'
             RETURNING id`,
            [documentId, identity.knowledgeSpaceId],
        );

        if (deleted.rowCount === 0) {
            throw new ApiError(
                409,
                'DOCUMENT_DELETE_RETRY_REQUIRED',
                'Document cleanup completed but the document record was not deleted. Retry deletion.',
            );
        }

        res.status(200).json({
            success: true,
            message: 'Document and its stored content deleted',
            data: { documentId },
        });
    },
);


serviceRouter.post(
    '/documents/:documentId/reprocess',
    requireServiceAuth,
    documentRateLimit,
    async (req, res) => {
        const identity = req.serviceIdentity;

        if (!identity) {
            throw new ApiError(
                401,
                'IDENTITY_MISSING',
                'Service identity could not be resolved',
            );
        }

        const documentId = req.params.documentId;

        if (
            typeof documentId !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(documentId)
        ) {
            throw new ApiError(400, 'INVALID_DOCUMENT_ID', 'A valid document ID is required');
        }

        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            const documentResult = await client.query<{ status: string }>(
                `SELECT status
                 FROM documents
                 WHERE id = $1 AND knowledge_space_id = $2
                 FOR UPDATE`,
                [documentId, identity.knowledgeSpaceId],
            );

            const document = documentResult.rows[0];

            if (!document) {
                throw new ApiError(404, 'DOCUMENT_NOT_FOUND', 'Document not found');
            }

            if (document.status !== 'active') {
                throw new ApiError(409, 'DOCUMENT_NOT_ACTIVE', 'Only active documents can be reprocessed');
            }

            const activeJob = await client.query(
                `SELECT j.id
                 FROM ingestion_jobs j
                 JOIN document_versions v
                   ON v.id = j.document_version_id
                  AND v.knowledge_space_id = j.knowledge_space_id
                 WHERE v.document_id = $1
                   AND j.knowledge_space_id = $2
                   AND j.status IN ('queued', 'processing')
                 LIMIT 1`,
                [documentId, identity.knowledgeSpaceId],
            );

            if (activeJob.rowCount) {
                throw new ApiError(
                    409,
                    'INGESTION_ALREADY_ACTIVE',
                    'This document already has an active ingestion job',
                );
            }

            const latestResult = await client.query<{
                version_number: number;
                original_filename: string;
                storage_key: string;
                mime_type: string;
                file_size_bytes: number;
                checksum_sha256: string;
            }>(
                `SELECT
                    version_number,
                    original_filename,
                    storage_key,
                    mime_type,
                    file_size_bytes,
                    checksum_sha256
                 FROM document_versions
                 WHERE document_id = $1
                   AND knowledge_space_id = $2
                 ORDER BY version_number DESC
                 LIMIT 1
                 FOR UPDATE`,
                [documentId, identity.knowledgeSpaceId],
            );

            const latest = latestResult.rows[0];

            if (!latest) {
                throw new ApiError(404, 'DOCUMENT_VERSION_NOT_FOUND', 'No document version exists');
            }

            const versionId = randomUUID();
            const ingestionJobId = randomUUID();
            const outboxId = randomUUID();
            const versionNumber = Number(latest.version_number) + 1;

            await client.query(
                `INSERT INTO document_versions (
                    id,
                    document_id,
                    version_number,
                    original_filename,
                    storage_key,
                    mime_type,
                    file_size_bytes,
                    checksum_sha256,
                    status,
                    is_current,
                    knowledge_space_id
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', false, $9)`,
                [
                    versionId,
                    documentId,
                    versionNumber,
                    latest.original_filename,
                    latest.storage_key,
                    latest.mime_type,
                    latest.file_size_bytes,
                    latest.checksum_sha256,
                    identity.knowledgeSpaceId,
                ],
            );

            await client.query(
                `INSERT INTO ingestion_jobs (
                    id,
                    document_version_id,
                    status,
                    attempt_count,
                    max_attempts,
                    available_at,
                    knowledge_space_id
                )
                VALUES ($1, $2, 'queued', 0, 3, NOW(), $3)`,
                [ingestionJobId, versionId, identity.knowledgeSpaceId],
            );

            await client.query(
                `INSERT INTO job_outbox (
                    id,
                    ingestion_job_id,
                    event_type,
                    status,
                    attempt_count,
                    max_attempts,
                    available_at,
                    knowledge_space_id
                )
                VALUES ($1, $2, 'ingestion.requested', 'pending', 0, 20, NOW(), $3)`,
                [outboxId, ingestionJobId, identity.knowledgeSpaceId],
            );

            await client.query('COMMIT');

            res.status(202).json({
                success: true,
                data: {
                    documentId,
                    versionId,
                    ingestionJobId,
                    versionNumber,
                    status: 'queued',
                    reusedExistingFile: true,
                },
            });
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
    },
);

serviceRouter.post('/retrieve', requireServiceAuth, aiRateLimit, async (req, res) => {
    const identity = req.serviceIdentity;

    if (!identity) {
        throw new ApiError(401, 'IDENTITY_MISSING', 'Service identity could not be resolved');
    }

    const body = req.body;

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ApiError(400, 'INVALID_REQUEST', 'A JSON request body is required');
    }

    const query = body.query;
    const limit = body.limit ?? 5;
    const candidateLimit = body.candidateLimit ?? 30;

    if (typeof query !== 'string' || !query.trim() || query.length > 2000) {
        throw new ApiError(400, 'INVALID_QUERY', 'Query must contain 1–2000 characters');
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
        throw new ApiError(400, 'INVALID_LIMIT', 'Limit must be between 1 and 20');
    }

    if (
        !Number.isInteger(candidateLimit) ||
        candidateLimit < limit ||
        candidateLimit > 50
    ) {
        throw new ApiError(
            400,
            'INVALID_CANDIDATE_LIMIT',
            'Candidate limit must be between limit and 50',
        );
    }

    const siteContext = createSiteContext(identity.knowledgeSpaceSlug, body);

    const versions = await pool.query<{ id: string }>(
        `
        SELECT version.id
        FROM document_versions AS version
        JOIN documents AS document
            ON document.id = version.document_id
            AND document.knowledge_space_id = version.knowledge_space_id
        WHERE
            version.knowledge_space_id = $1
            AND version.is_current = TRUE
            AND version.status = 'ready'
            AND document.status = 'active'
        `,
        [identity.knowledgeSpaceId],
    );

    const currentVersionIds = versions.rows.map((row) => row.id);

    let response: Response;

    try {
        const identityToken = await getGoogleIdentityToken(env.AI_SERVICE_URL);

        response = await fetch(
            `${env.AI_SERVICE_URL.replace(/\/+$/, '')}/internal/v1/retrieve`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${identityToken}`,
                    'X-AI-Service-Key': env.AI_SERVICE_API_KEY,
                },
                body: JSON.stringify({
                    query: query.trim(),
                    knowledge_space_id: identity.knowledgeSpaceId,
                    current_version_ids: currentVersionIds,
                    limit,
                    candidate_limit: candidateLimit,
                    site_context: siteContext,
                }),
                signal: AbortSignal.timeout(60_000),
            },
        );
    } catch (error) {
        logger.error({ err: error }, 'AI retrieval service unavailable');
        throw new ApiError(502, 'AI_SERVICE_UNAVAILABLE', 'Retrieval service unavailable');
    }

    const responseText = await response.text();

    if (!response.ok) {
        logger.error(
            { status: response.status, response: responseText.slice(0, 500) },
            'AI retrieval request failed',
        );
        throw new ApiError(502, 'AI_RETRIEVAL_FAILED', 'Retrieval request failed');
    }

    let result: { success?: boolean; results?: unknown[] };

    try {
        result = JSON.parse(responseText) as typeof result;
    } catch {
        throw new ApiError(502, 'INVALID_AI_RESPONSE', 'AI service returned invalid JSON');
    }

    if (result.success !== true || !Array.isArray(result.results)) {
        throw new ApiError(502, 'INVALID_AI_RESPONSE', 'AI service returned an invalid result');
    }

    res.status(200).json({
        success: true,
        data: result,
    });
});


// Stream a grounded answer using the authenticated knowledge space.
serviceRouter.post('/answer/stream', requireServiceAuth, aiRateLimit, async (req, res) => {
    const identity = req.serviceIdentity;

    if (!identity) {
        throw new ApiError(401, 'IDENTITY_MISSING', 'Service identity could not be resolved');
    }

    const body = req.body;

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ApiError(400, 'INVALID_REQUEST', 'A JSON request body is required');
    }

    const query = body.query;
    const limit = body.limit ?? 5;
    const candidateLimit = body.candidateLimit ?? 30;
    const siteContext = createSiteContext(identity.knowledgeSpaceSlug, body);

    if (typeof query !== 'string' || !query.trim() || query.length > 2000) {
        throw new ApiError(400, 'INVALID_QUERY', 'Query must contain 1–2000 characters');
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
        throw new ApiError(400, 'INVALID_LIMIT', 'Limit must be between 1 and 20');
    }

    if (
        !Number.isInteger(candidateLimit) ||
        candidateLimit < limit ||
        candidateLimit > 50
    ) {
        throw new ApiError(
            400,
            'INVALID_CANDIDATE_LIMIT',
            'Candidate limit must be between limit and 50',
        );
    }

    const versions = await pool.query<{ id: string }>(
        `
        SELECT version.id
        FROM document_versions AS version
        JOIN documents AS document
            ON document.id = version.document_id
            AND document.knowledge_space_id = version.knowledge_space_id
        WHERE
            version.knowledge_space_id = $1
            AND version.is_current = TRUE
            AND version.status = 'ready'
            AND document.status = 'active'
        `,
        [identity.knowledgeSpaceId],
    );

    const currentVersionIds = versions.rows.map((row) => row.id);
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, AI_STREAM_TIMEOUT_MS);

    const abortOnDisconnect = () => {
        if (!res.writableEnded) controller.abort();
    };

    res.once('close', abortOnDisconnect);

    try {

        const identityToken = await getGoogleIdentityToken(env.AI_SERVICE_URL);
        const response = await fetch(
            `${env.AI_SERVICE_URL.replace(/\/+$/, '')}/internal/v1/answer/stream`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${identityToken}`,
                    'X-AI-Service-Key': env.AI_SERVICE_API_KEY,
                },
                body: JSON.stringify({
                    query: query.trim(),
                    knowledge_space_id: identity.knowledgeSpaceId,
                    current_version_ids: currentVersionIds,
                    limit,
                    candidate_limit: candidateLimit,
                    site_context: siteContext,
                }),
                signal: controller.signal,
            },
        );

        if (!response.ok) {
            logger.error(
                { status: response.status },
                'AI streaming answer request failed',
            );


            if (response.status === 503) {
                throw new ApiError(503, 'LLM_PROVIDERS_UNAVAILABLE', 'All answer providers are unavailable');
            }

            throw new ApiError(502, 'AI_ANSWER_FAILED', 'Answer streaming failed');
        }

        if (!response.body) {
            throw new ApiError(502, 'EMPTY_AI_STREAM', 'AI service returned an empty stream');
        }

        const contentType = response.headers.get('content-type') ?? '';

        if (!contentType.includes('text/event-stream')) {
            throw new ApiError(502, 'INVALID_AI_STREAM', 'AI service returned an invalid stream');
        }

        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();

        const reader = response.body.getReader();
        let streamCompleted = false;

        try {
            while (!res.destroyed) {
                const { done, value } = await reader.read();

                if (done) {
                    streamCompleted = true;
                    break;
                }

                if (!res.write(value)) {
                    await new Promise<void>((resolve) => {
                        const finish = () => {
                            res.off('drain', finish);
                            res.off('close', finish);
                            resolve();
                        };

                        if (res.destroyed || res.writableEnded) {
                            resolve();
                            return;
                        }

                        res.once('drain', finish);
                        res.once('close', finish);

                        if (res.destroyed || res.writableEnded) {
                            finish();
                        }
                    });
                }
            }
        } finally {
            if (!streamCompleted) {
                await reader.cancel().catch(() => undefined);
            }

            reader.releaseLock();
        }

        if (!res.destroyed && !res.writableEnded) {
            res.end();
        }
    } catch (error) {
        if (controller.signal.aborted && res.destroyed) {
            logger.info('Streaming client disconnected; upstream request cancelled');
            return;
        }

        if (timedOut) {
            if (res.headersSent) {
                if (!res.destroyed && !res.writableEnded) {
                    res.write('event: error\ndata: {"type":"error","message":"Answer generation timed out"}\n\n');
                    res.end();
                }
                return;
            }

            throw new ApiError(504, 'AI_STREAM_TIMEOUT', 'Answer generation timed out');
        }

        if (res.headersSent) {
            logger.error({ err: error }, 'Answer stream interrupted');
            if (!res.destroyed && !res.writableEnded) res.end();
            return;
        }

        throw error;
    } finally {
        clearTimeout(timeout);
        res.off('close', abortOnDisconnect);
    }
});


// Generate a grounded answer using the authenticated knowledge space.
serviceRouter.post('/answer', requireServiceAuth, aiRateLimit, async (req, res) => {
    const identity = req.serviceIdentity;

    if (!identity) {
        throw new ApiError(401, 'IDENTITY_MISSING', 'Service identity could not be resolved');
    }

    const body = req.body;

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ApiError(400, 'INVALID_REQUEST', 'A JSON request body is required');
    }

    const query = body.query;
    const limit = body.limit ?? 5;
    const candidateLimit = body.candidateLimit ?? 30;

    if (typeof query !== 'string' || !query.trim() || query.length > 2000) {
        throw new ApiError(400, 'INVALID_QUERY', 'Query must contain 1–2000 characters');
    }

    if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
        throw new ApiError(400, 'INVALID_LIMIT', 'Limit must be between 1 and 20');
    }

    if (
        !Number.isInteger(candidateLimit) ||
        candidateLimit < limit ||
        candidateLimit > 50
    ) {
        throw new ApiError(
            400,
            'INVALID_CANDIDATE_LIMIT',
            'Candidate limit must be between limit and 50',
        );
    }

    const versions = await pool.query<{ id: string }>(
        `
        SELECT version.id
        FROM document_versions AS version
        JOIN documents AS document
            ON document.id = version.document_id
            AND document.knowledge_space_id = version.knowledge_space_id
        WHERE
            version.knowledge_space_id = $1
            AND version.is_current = TRUE
            AND version.status = 'ready'
            AND document.status = 'active'
        `,
        [identity.knowledgeSpaceId],
    );

    const currentVersionIds = versions.rows.map((row) => row.id);

    const siteContext = createSiteContext(identity.knowledgeSpaceSlug, body);

    const cacheKey = createAnswerCacheKey({
        knowledgeSpaceId: identity.knowledgeSpaceId,
        versionIds: currentVersionIds,
        query,
        limit,
        candidateLimit,
        siteContext,
    });

    try {
        const cached = await redis.get(cacheKey);

        if (cached) {
            res.setHeader('X-RAG-Cache', 'HIT');
            res.status(200).json(JSON.parse(cached));
            return;
        }
    } catch (error) {
        logger.warn({ err: error }, 'RAG answer cache lookup failed');
    }

    let response: Response;

    try {
        const identityToken = await getGoogleIdentityToken(env.AI_SERVICE_URL);

        response = await fetch(
            `${env.AI_SERVICE_URL.replace(/\/+$/, '')}/internal/v1/answer`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${identityToken}`,
                    'X-AI-Service-Key': env.AI_SERVICE_API_KEY,
                },
                body: JSON.stringify({
                    query: query.trim(),
                    knowledge_space_id: identity.knowledgeSpaceId,
                    current_version_ids: currentVersionIds,
                    limit,
                    candidate_limit: candidateLimit,
                }),
                signal: AbortSignal.timeout(120_000),
            },
        );
    } catch (error) {
        logger.error({ err: error }, 'AI answer service unavailable');
        throw new ApiError(502, 'AI_SERVICE_UNAVAILABLE', 'Answer service unavailable');
    }
    const responseText = await response.text();

    if (!response.ok) {
        logger.error(
            { status: response.status, response: responseText.slice(0, 500) },
            'AI answer request failed',
        );

        if (response.status === 503) {
            throw new ApiError(503, 'LLM_PROVIDERS_UNAVAILABLE', 'All answer providers are unavailable');
        }

        throw new ApiError(502, 'AI_ANSWER_FAILED', 'Answer generation failed');
    }

    let result: {
        success?: boolean;
        answer?: string;
        provider?: string | null;
        model?: string | null;
        results?: unknown[];
    };

    try {
        result = JSON.parse(responseText) as typeof result;
    } catch {
        throw new ApiError(502, 'INVALID_AI_RESPONSE', 'AI service returned invalid JSON');
    }

    if (
        result.success !== true ||
        typeof result.answer !== 'string' ||
        !Array.isArray(result.results)
    ) {
        throw new ApiError(502, 'INVALID_AI_RESPONSE', 'AI service returned an invalid answer');
    }

    const payload = {
        success: true,
        data: result,
    };

    try {
        await redis.set(
            cacheKey,
            JSON.stringify(payload),
            'EX',
            ANSWER_CACHE_TTL_SECONDS,
        );
    } catch (error) {
        logger.warn({ err: error }, 'RAG answer cache storage failed');
    }

    res.setHeader('X-RAG-Cache', 'MISS');
    res.status(200).json(payload);
});
