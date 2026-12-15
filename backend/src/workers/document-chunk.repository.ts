import { pool } from '../db/pool.js';
import type { IngestionResult } from '../modules/ingestion/ingestion-pipeline.js';

export const documentChunkRepository = {
    async replaceVersionChunks(input: {
        knowledgeSpaceId: string;
        documentVersionId: string;
        result: IngestionResult;
    }): Promise<void> {
        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            for (const chunk of input.result.chunks) {
                await client.query(
                    `INSERT INTO document_chunks (
                        knowledge_space_id,
                        document_version_id,
                        chunk_index,
                        content,
                        token_count,
                        qdrant_point_id,
                        embedding_model,
                        metadata
                    )
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
                    ON CONFLICT (document_version_id, chunk_index)
                    DO UPDATE SET
                        knowledge_space_id = EXCLUDED.knowledge_space_id,
                        content = EXCLUDED.content,
                        token_count = EXCLUDED.token_count,
                        qdrant_point_id = EXCLUDED.qdrant_point_id,
                        embedding_model = EXCLUDED.embedding_model,
                        metadata = EXCLUDED.metadata`,
                    [
                        input.knowledgeSpaceId,
                        input.documentVersionId,
                        chunk.index,
                        chunk.text,
                        chunk.tokenCount,
                        chunk.pointId,
                        input.result.embeddingModel,
                        JSON.stringify(chunk.metadata),
                    ],
                );
            }

            // Remove stale chunks if a retry produces fewer chunks.
            await client.query(
                `DELETE FROM document_chunks
                 WHERE knowledge_space_id = $1
                   AND document_version_id = $2
                   AND chunk_index >= $3`,
                [
                    input.knowledgeSpaceId,
                    input.documentVersionId,
                    input.result.chunkCount,
                ],
            );

            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    },
};
