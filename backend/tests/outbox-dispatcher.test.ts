import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    connect: vi.fn(),
    clientQuery: vi.fn(),
    release: vi.fn(),
    query: vi.fn(),
    add: vi.fn(),
}));

vi.mock('../src/db/pool.js', () => ({
    pool: {
        connect: mocks.connect,
        query: mocks.query,
    },
}));

vi.mock('../src/queues/ingestion.queue.js', () => ({
    ingestionQueue: {
        add: mocks.add,
    },
}));

import { dispatchOutboxBatch } from '../src/workers/outbox-dispatcher.js';

const event = {
    id: 'outbox-1',
    knowledge_space_id: 'space-1',
    ingestion_job_id: 'job-1',
    attempt_count: 2,
    max_attempts: 5,
};

describe('Outbox dispatcher', () => {
    beforeEach(() => {
        vi.clearAllMocks();

        mocks.connect.mockResolvedValue({
            query: mocks.clientQuery,
            release: mocks.release,
        });

        mocks.clientQuery.mockImplementation(async (sql: string) => {
            if (sql.includes('WITH candidates')) {
                return { rows: [event] };
            }
            return { rows: [] };
        });

        mocks.query.mockResolvedValue({ rowCount: 1, rows: [] });
        mocks.add.mockResolvedValue({});
    });

    it('publishes claimed events and marks them published', async () => {
        const count = await dispatchOutboxBatch();

        expect(count).toBe(1);
        expect(mocks.add).toHaveBeenCalledWith(
            'process-document',
            { ingestionJobId: 'job-1' },
            { jobId: 'ingestion-job-1-delivery-2' },
        );

        expect(mocks.query).toHaveBeenCalledWith(
            expect.stringContaining("status = 'published'"),
            expect.any(Array),
        );
        expect(mocks.clientQuery).toHaveBeenCalledWith('COMMIT');
        expect(mocks.release).toHaveBeenCalledOnce();
    });

    it('schedules a retry when BullMQ publishing fails', async () => {
        mocks.add.mockRejectedValue(new Error('Redis unavailable'));

        const count = await dispatchOutboxBatch();

        expect(count).toBe(1);
        expect(mocks.query).toHaveBeenCalledWith(
            expect.stringContaining("ELSE 'pending'"),
            expect.arrayContaining([
                'outbox-1',
                expect.any(String),
                4_000,
                'Redis unavailable',
            ]),
        );
        expect(mocks.clientQuery).toHaveBeenCalledWith('COMMIT');
        expect(mocks.release).toHaveBeenCalledOnce();
    });

    it('does not retry publishing when the final status update fails', async () => {
        mocks.query.mockRejectedValueOnce(new Error('Database unavailable'));

        const count = await dispatchOutboxBatch();

        expect(count).toBe(1);
        expect(mocks.add).toHaveBeenCalledOnce();
        expect(mocks.query).toHaveBeenCalledOnce();
        expect(mocks.clientQuery).toHaveBeenCalledWith('COMMIT');
        expect(mocks.release).toHaveBeenCalledOnce();
    });
});
