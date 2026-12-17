import { createHash } from 'node:crypto';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { documentStorage } from '../../storage/document-storage-provider.js';
import type {
    IngestionInput,
    IngestionPipeline,
    IngestionResult,
} from './ingestion-pipeline.js';
import { getGoogleIdentityToken } from '../../utils/google-cloud-auth.js';

const aiServiceResponseSchema = z.object({
    success: z.literal(true),
    document_id: z.string().uuid(),
    document_version_id: z.string().uuid(),
    knowledge_space_id: z.string().uuid(),
    chunk_count: z.number().int().positive(),
    stored_count: z.number().int().positive(),
    embedding_model: z.string().min(1),
    chunks: z.array(
        z.object({
            index: z.number().int().nonnegative(),
            text: z.string().min(1),
            token_count: z.number().int().positive(),
            point_id: z.string().uuid(),
            metadata: z.record(z.string(), z.unknown()),
        }),
    ).min(1),
});

export class HttpIngestionPipeline implements IngestionPipeline {
    async process(input: IngestionInput): Promise<IngestionResult> {
        const stream = await documentStorage.openReadStream(input.storageKey);
        const fileChunks: Buffer[] = [];
        const hash = createHash('sha256');
        let fileSize = 0;

        for await (const part of stream) {
            if (input.signal.aborted) {
                stream.destroy();
                throw input.signal.reason ?? new Error('Ingestion aborted');
            }

            const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
            fileSize += chunk.length;

            if (fileSize > input.fileSizeBytes) {
                stream.destroy();
                throw new Error('Stored document exceeds recorded file size');
            }

            hash.update(chunk);
            fileChunks.push(chunk);
        }

        if (fileSize !== input.fileSizeBytes) {
            throw new Error(
                `Stored document size mismatch: expected ${input.fileSizeBytes}, received ${fileSize}`,
            );
        }

        if (hash.digest('hex') !== input.checksumSha256) {
            throw new Error('Stored document checksum mismatch');
        }

        const identityToken = await getGoogleIdentityToken(env.AI_SERVICE_URL);

        const response = await fetch(
            `${env.AI_SERVICE_URL.replace(/\/+$/, '')}/internal/v1/ingest`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/octet-stream',
                    'Authorization': `Bearer ${identityToken}`,
                    'X-AI-Service-Key': env.AI_SERVICE_API_KEY,
                    'X-Knowledge-Space-Id': input.knowledgeSpaceId,
                    'X-Document-Id': input.documentId,
                    'X-Document-Title': input.documentTitle,
                    'X-Document-Version-Id': input.documentVersionId,
                    'X-Mime-Type': input.mimeType,
                },
                body: Buffer.concat(fileChunks),
                signal: AbortSignal.any([
                    input.signal,
                    AbortSignal.timeout(10 * 60 * 1000),
                ]),
            },
        );

        const responseText = await response.text();

        if (!response.ok) {
            throw new Error(
                `AI service returned HTTP ${response.status}: ${responseText.slice(0, 500)}`,
            );
        }

        let rawResult: unknown;

        try {
            rawResult = JSON.parse(responseText);
        } catch {
            throw new Error('AI service returned invalid JSON');
        }

        const parsed = aiServiceResponseSchema.safeParse(rawResult);

        if (!parsed.success) {
            throw new Error(
                `AI service returned an invalid ingestion result: ${parsed.error.message}`,
            );
        }

        const result = parsed.data;

        if (
            result.document_id !== input.documentId ||
            result.document_version_id !== input.documentVersionId ||
            result.knowledge_space_id !== input.knowledgeSpaceId
        ) {
            throw new Error('AI service returned mismatched document identifiers');
        }

        if (
            result.stored_count !== result.chunk_count ||
            result.chunks.length !== result.chunk_count ||
            result.chunks.some((chunk, index) => chunk.index !== index) ||
            new Set(result.chunks.map((chunk) => chunk.point_id)).size !== result.chunk_count
        ) {
            throw new Error('AI service returned inconsistent or unverified chunk records');
        }

        return {
            chunkCount: result.chunk_count,
            embeddingModel: result.embedding_model,
            chunks: result.chunks.map((chunk) => ({
                index: chunk.index,
                text: chunk.text,
                tokenCount: chunk.token_count,
                pointId: chunk.point_id,
                metadata: chunk.metadata,
            })),
        };
    }
}

export const httpIngestionPipeline = new HttpIngestionPipeline();
