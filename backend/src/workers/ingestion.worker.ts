
import type { Job, Processor } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { documentChunkRepository } from './document-chunk.repository.js';
import { Worker } from 'bullmq';
import {
    INGESTION_QUEUE_NAME,
    type IngestionJobPayload,
} from '../queues/ingestion.queue.js';
import { workerRedis } from '../queues/worker-redis-connection.js';

import { logger } from '../config/logger.js';
import type { IngestionPipeline } from '../modules/ingestion/ingestion-pipeline.js';
import { ingestionJobRepository } from './ingestion-job.repository.js';
import { ingestionJobLifecycle } from './ingestion-job.lifecycle.js';

const LEASE_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 10_000;
const MAX_RETRY_DELAY_MS = 5 * 60 * 1000;

const payloadSchema = z.object({
    ingestionJobId: z.string().uuid(),
});

function getErrorMessage(error: unknown): string {
    return error instanceof Error
        ? error.message.slice(0, 1000)
        : 'Unknown ingestion error';
}

function getRetryDelay(attemptCount: number): number {
    return Math.min(
        2_000 * 2 ** Math.max(0, attemptCount - 1),
        MAX_RETRY_DELAY_MS,
    );
}

export function createIngestionProcessor(
    pipeline: IngestionPipeline,
): Processor<IngestionJobPayload, void, string> {
    return async (job: Job<IngestionJobPayload>): Promise<void> => {
        const parsed = payloadSchema.safeParse(job.data);

        if (!parsed.success) {
            throw new Error('Invalid ingestion job payload');
        }

        const workerId = randomUUID();

        const claimed = await ingestionJobRepository.claim(
            parsed.data.ingestionJobId,
            workerId,
            LEASE_MS,
        );

        if (!claimed) {
            logger.info(
                { ingestionJobId: parsed.data.ingestionJobId },
                'Ingestion job was not eligible for claiming',
            );
            return;
        }

        const ownership = {
            ingestionJobId: claimed.id,
            workerId,
        };

        const controller = new AbortController();

        let heartbeatInFlight = false;
        let leaseLost = false;

        const heartbeatTimer = setInterval(() => {
            if (heartbeatInFlight || controller.signal.aborted) {
                return;
            }

            heartbeatInFlight = true;

            void ingestionJobRepository
                .heartbeat(claimed.id, workerId, LEASE_MS)
                .then((alive) => {
                    if (!alive) {
                        leaseLost = true;
                        controller.abort(
                            new Error('Ingestion worker lease was lost'),
                        );
                    }
                })
                .catch((error: unknown) => {
                    leaseLost = true;
                    controller.abort(error);

                    logger.error(
                        { err: error, ingestionJobId: claimed.id },
                        'Ingestion heartbeat failed',
                    );
                })
                .finally(() => {
                    heartbeatInFlight = false;
                });
        }, HEARTBEAT_INTERVAL_MS);

        try {
            const result = await pipeline.process({
                ingestionJobId: claimed.id,
                knowledgeSpaceId: claimed.knowledgeSpaceId,
                documentVersionId: claimed.documentVersionId,
                documentId: claimed.documentId,
                documentTitle: claimed.documentTitle,
                storageKey: claimed.storageKey,
                originalFilename: claimed.originalFilename,
                mimeType: claimed.mimeType,
                fileSizeBytes: claimed.fileSizeBytes,
                checksumSha256: claimed.checksumSha256,
                signal: controller.signal,
            });

            if (controller.signal.aborted || leaseLost) {
                logger.warn(
                    { ingestionJobId: claimed.id },
                    'Ingestion stopped because worker ownership was lost',
                );
                return;
            }

            if (
                !Number.isInteger(result.chunkCount) ||
                result.chunkCount <= 0 ||
                !result.embeddingModel.trim()
            ) {
                throw new Error('Ingestion pipeline returned an invalid result');
            }

            await documentChunkRepository.replaceVersionChunks({
                knowledgeSpaceId: claimed.knowledgeSpaceId,
                documentVersionId: claimed.documentVersionId,
                result,
            });

            if (controller.signal.aborted || leaseLost) {
                logger.warn(
                    { ingestionJobId: claimed.id },
                    'Ingestion stopped because worker ownership was lost',
                );
                return;
            }

            const completed = await ingestionJobLifecycle.complete(ownership);

            if (!completed) {
                logger.warn(
                    { ingestionJobId: claimed.id },
                    'Worker could not complete job because ownership was lost',
                );
                return;
            }

            logger.info(
                {
                    ingestionJobId: claimed.id,
                    chunkCount: result.chunkCount,
                    embeddingModel: result.embeddingModel,
                },
                'Document ingestion completed',
            );
        } catch (error) {
            if (controller.signal.aborted || leaseLost) {
                logger.warn(
                    { ingestionJobId: claimed.id },
                    'Worker stopped after losing its lease',
                );
                return;
            }

            const outcome = await ingestionJobLifecycle.fail(ownership, {
                code: 'INGESTION_PROCESSING_FAILED',
                message: getErrorMessage(error),
                retryDelayMs: getRetryDelay(claimed.attemptCount),
            });

            logger.error(
                {
                    err: error,
                    ingestionJobId: claimed.id,
                    attemptCount: claimed.attemptCount,
                    outcome,
                },
                'Document ingestion attempt failed',
            );

            if (outcome === 'lost') {
                logger.warn(
                    { ingestionJobId: claimed.id },
                    'Failure could not be recorded because worker ownership was lost',
                );
            }
        } finally {
            clearInterval(heartbeatTimer);
        }
    };
}


export function createIngestionWorker(
    pipeline: IngestionPipeline,
): Worker<IngestionJobPayload, void, string> {
    const worker = new Worker<IngestionJobPayload, void, string>(
        INGESTION_QUEUE_NAME,
        createIngestionProcessor(pipeline),
        {
            connection: workerRedis,
            concurrency: 2,
            lockDuration: 60_000,
            stalledInterval: 30_000,
            maxStalledCount: 1,
        },
    );

    worker.on('completed', (job) => {
        logger.debug({ jobId: job.id }, 'BullMQ ingestion delivery completed');
    });

    worker.on('failed', (job, error) => {
        logger.error(
            { jobId: job?.id, err: error },
            'BullMQ ingestion delivery failed',
        );
    });

    worker.on('error', (error) => {
        logger.error({ err: error }, 'BullMQ ingestion worker error');
    });

    return worker;
}