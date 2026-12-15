
import type { ColumnDefinitions, MigrationBuilder } from 'node-pg-migrate';

export const shorthands: ColumnDefinitions | undefined = undefined;

export async function up(pgm: MigrationBuilder): Promise<void> {
    pgm.addColumn('ingestion_jobs', {
        worker_id: {
            type: 'varchar(255)',
            notNull: false,
        },
        lease_expires_at: {
            type: 'timestamptz',
            notNull: false,
        },
    });

    pgm.addConstraint('ingestion_jobs', 'ingestion_jobs_worker_lease_check', {
        check: `
            (
                status = 'processing'
                AND worker_id IS NOT NULL
                AND lease_expires_at IS NOT NULL
            )
            OR
            (
                status <> 'processing'
                AND worker_id IS NULL
                AND lease_expires_at IS NULL
            )
        `,
    });

    pgm.createIndex(
        'ingestion_jobs',
        ['lease_expires_at'],
        {
            name: 'ingestion_jobs_expired_lease_index',
            where: "status = 'processing'",
        },
    );
}

export async function down(pgm: MigrationBuilder): Promise<void> {
    pgm.dropIndex(
        'ingestion_jobs',
        ['lease_expires_at'],
        { name: 'ingestion_jobs_expired_lease_index' },
    );

    pgm.dropConstraint(
        'ingestion_jobs',
        'ingestion_jobs_worker_lease_check',
    );

    pgm.dropColumns('ingestion_jobs', [
        'worker_id',
        'lease_expires_at',
    ]);
}
