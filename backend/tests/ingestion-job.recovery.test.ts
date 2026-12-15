import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    connect: vi.fn(),
    query: vi.fn(),
    release: vi.fn(),
}));

vi.mock('../src/db/pool.js', () => ({
    pool: {
        connect: mocks.connect,
    },
}));

import { IngestionJobRecovery } from '../src/workers/ingestion-job.recovery.js';

describe('IngestionJobRecovery', () => {
    let recovery: IngestionJobRecovery;

    beforeEach(() => {
        vi.clearAllMocks();

        mocks.connect.mockResolvedValue({
            query: mocks.query,
            release: mocks.release,
        });

        recovery = new IngestionJobRecovery();
    });

    it('requeues expired jobs when attempts remain', async () => {
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes('SELECT') && sql.includes('FROM ingestion_jobs')) {
                return {
                    rows: [{
                        id: 'job-1',
                        knowledge_space_id: 'space-1',
                        document_version_id: 'version-1',
                        attempt_count: 1,
                        max_attempts: 3,
                    }],
                };
            }

            return { rows: [] };
        });

        const result = await recovery.recoverExpiredJobs();

        expect(result).toEqual({ recovered: 1, failed: 0 });

        expect(mocks.query).toHaveBeenCalledWith(
            expect.stringContaining("status = 'queued'"),
            ['job-1', 2_000],
        );

        expect(mocks.query).toHaveBeenCalledWith(
            expect.stringContaining("status = 'pending'"),
            ['version-1', 'space-1'],
        );

        expect(mocks.query).toHaveBeenCalledWith(
            expect.stringContaining("status = 'published'"),
            ['space-1', 'job-1', 2_000],
        );

        expect(mocks.query).toHaveBeenCalledWith('COMMIT');
        expect(mocks.release).toHaveBeenCalledOnce();
    });

    it('marks jobs failed when maximum attempts are exhausted', async () => {
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes('SELECT') && sql.includes('FROM ingestion_jobs')) {
                return {
                    rows: [{
                        id: 'job-2',
                        knowledge_space_id: 'space-1',
                        document_version_id: 'version-2',
                        attempt_count: 3,
                        max_attempts: 3,
                    }],
                };
            }

            return { rows: [] };
        });

        const result = await recovery.recoverExpiredJobs();

        expect(result).toEqual({ recovered: 0, failed: 1 });

        expect(mocks.query).toHaveBeenCalledWith(
            expect.stringContaining("status = 'failed'"),
            ['job-2'],
        );

        expect(mocks.query).toHaveBeenCalledWith(
            expect.stringContaining('is_current = FALSE'),
            ['version-2', 'space-1'],
        );

        expect(mocks.query).toHaveBeenCalledWith('COMMIT');
        expect(mocks.release).toHaveBeenCalledOnce();
    });

    it('commits successfully when there are no expired jobs', async () => {
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes('SELECT') && sql.includes('FROM ingestion_jobs')) {
                return { rows: [] };
            }

            return { rows: [] };
        });

        const result = await recovery.recoverExpiredJobs();

        expect(result).toEqual({ recovered: 0, failed: 0 });
        expect(mocks.query).toHaveBeenCalledWith('COMMIT');
        expect(mocks.release).toHaveBeenCalledOnce();
    });

    it('rolls back and releases the client when recovery fails', async () => {
        mocks.query
            .mockResolvedValueOnce({ rows: [] })
            .mockRejectedValueOnce(new Error('Database update failed'))
            .mockResolvedValueOnce({ rows: [] });

        await expect(recovery.recoverExpiredJobs()).rejects.toThrow(
            'Database update failed',
        );

        expect(mocks.query).toHaveBeenCalledWith('ROLLBACK');
        expect(mocks.release).toHaveBeenCalledOnce();
        expect(mocks.query).not.toHaveBeenCalledWith('COMMIT');
    });
});
