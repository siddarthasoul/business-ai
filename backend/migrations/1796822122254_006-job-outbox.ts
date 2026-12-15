
import type { MigrationBuilder } from 'node-pg-migrate';

export const up = (pgm: MigrationBuilder): void => {
    // Required for tenant-safe composite foreign key.
    pgm.addConstraint(
        'ingestion_jobs',
        'ingestion_jobs_business_id_id_unique',
        {
            unique: ['business_id', 'id'],
        },
    );

    // Transactional outbox: records events that must be
    // reliably published to BullMQ.
    pgm.createTable('job_outbox', {
        id: {
            type: 'uuid',
            primaryKey: true,
            default: pgm.func('gen_random_uuid()'),
        },
        business_id: {
            type: 'uuid',
            notNull: true,
        },
        ingestion_job_id: {
            type: 'uuid',
            notNull: true,
        },
        event_type: {
            type: 'varchar(100)',
            notNull: true,
            default: 'ingestion.requested',
        },
        status: {
            type: 'varchar(20)',
            notNull: true,
            default: 'pending',
        },
        attempt_count: {
            type: 'integer',
            notNull: true,
            default: 0,
        },
        max_attempts: {
            type: 'integer',
            notNull: true,
            default: 20,
        },
        available_at: {
            type: 'timestamptz',
            notNull: true,
            default: pgm.func('current_timestamp'),
        },
        locked_by: {
            type: 'varchar(255)',
            notNull: false,
        },
        locked_until: {
            type: 'timestamptz',
            notNull: false,
        },
        published_at: {
            type: 'timestamptz',
            notNull: false,
        },
        last_error: {
            type: 'text',
            notNull: false,
        },
        created_at: {
            type: 'timestamptz',
            notNull: true,
            default: pgm.func('current_timestamp'),
        },
        updated_at: {
            type: 'timestamptz',
            notNull: true,
            default: pgm.func('current_timestamp'),
        },
    });

    pgm.addConstraint('job_outbox', 'job_outbox_ingestion_job_fk', {
        foreignKeys: {
            columns: ['business_id', 'ingestion_job_id'],
            references: 'ingestion_jobs(business_id, id)',
            onDelete: 'CASCADE',
        },
    });

    pgm.addConstraint('job_outbox', 'job_outbox_event_type_check', {
        check: "event_type = 'ingestion.requested'",
    });

    pgm.addConstraint('job_outbox', 'job_outbox_status_check', {
        check: "status IN ('pending', 'processing', 'published', 'dead')",
    });

    pgm.addConstraint('job_outbox', 'job_outbox_attempts_check', {
        check: `
            attempt_count >= 0
            AND max_attempts > 0
            AND attempt_count <= max_attempts
        `,
    });

    pgm.addConstraint('job_outbox', 'job_outbox_lock_check', {
        check: `
            (
                status = 'processing'
                AND locked_by IS NOT NULL
                AND length(trim(locked_by)) > 0
                AND locked_until IS NOT NULL
            )
            OR
            (
                status <> 'processing'
                AND locked_by IS NULL
                AND locked_until IS NULL
            )
        `,
    });

    pgm.addConstraint('job_outbox', 'job_outbox_published_check', {
        check: `
            (status = 'published' AND published_at IS NOT NULL)
            OR
            (status <> 'published' AND published_at IS NULL)
        `,
    });

    // One event of this type per ingestion job.
    pgm.addConstraint('job_outbox', 'job_outbox_job_event_unique', {
        unique: ['business_id', 'ingestion_job_id', 'event_type'],
    });

    // Pending events ready for dispatch.
    pgm.createIndex('job_outbox', ['available_at', 'created_at'], {
        name: 'job_outbox_pending_available_index',
        where: "status = 'pending'",
    });

    // Recover events whose dispatcher lease expired.
    pgm.createIndex('job_outbox', ['locked_until'], {
        name: 'job_outbox_expired_lock_index',
        where: "status = 'processing'",
    });

    pgm.createIndex('job_outbox', ['business_id', 'created_at'], {
        name: 'job_outbox_business_created_index',
    });

    pgm.createTrigger('job_outbox', 'trg_job_outbox_updated_at', {
        when: 'BEFORE',
        operation: 'UPDATE',
        function: 'set_updated_at_timestamp',
        level: 'ROW',
    });
};

export const down = (pgm: MigrationBuilder): void => {
    pgm.dropTrigger('job_outbox', 'trg_job_outbox_updated_at', {
        ifExists: true,
    });

    pgm.dropTable('job_outbox');

    pgm.dropConstraint(
        'ingestion_jobs',
        'ingestion_jobs_business_id_id_unique',
    );
};
