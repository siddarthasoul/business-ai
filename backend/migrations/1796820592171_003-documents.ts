
import type { MigrationBuilder } from 'node-pg-migrate';

export const up = (pgm: MigrationBuilder): void => {
    // --------------------------------------------------
    // 1. DOCUMENTS
    // One record per logical document.
    // Re-uploads create new document_versions rows.
    // --------------------------------------------------

    pgm.createTable('documents', {
        id: {
            type: 'uuid',
            primaryKey: true,
            default: pgm.func('gen_random_uuid()'),
        },
        business_id: {
            type: 'uuid',
            notNull: true,
            references: '"businesses"(id)',
            onDelete: 'CASCADE',
        },
        title: {
            type: 'varchar(255)',
            notNull: true,
        },
        description: {
            type: 'text',
            notNull: false,
        },
        status: {
            type: 'varchar(20)',
            notNull: true,
            default: 'active',
        },
        created_by: {
            type: 'uuid',
            notNull: true,
            references: '"users"(id)',
            onDelete: 'RESTRICT',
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

    pgm.addConstraint('documents', 'documents_business_id_id_unique', {
        unique: ['business_id', 'id'],
    });

    pgm.addConstraint('documents', 'documents_title_not_empty', {
        check: "length(trim(title)) > 0",
    });

    pgm.addConstraint('documents', 'documents_status_check', {
        check: "status IN ('active', 'archived')",
    });

    pgm.createIndex('documents', ['business_id', 'status']);
    pgm.createIndex('documents', ['business_id', 'created_at']);

    // --------------------------------------------------
    // 2. DOCUMENT VERSIONS
    // Each upload creates a new immutable version.
    // --------------------------------------------------

    pgm.createTable('document_versions', {
        id: {
            type: 'uuid',
            primaryKey: true,
            default: pgm.func('gen_random_uuid()'),
        },
        business_id: {
            type: 'uuid',
            notNull: true,
        },
        document_id: {
            type: 'uuid',
            notNull: true,
        },
        version_number: {
            type: 'integer',
            notNull: true,
        },
        original_filename: {
            type: 'varchar(512)',
            notNull: true,
        },
        storage_key: {
            type: 'varchar(1024)',
            notNull: true,
        },
        mime_type: {
            type: 'varchar(150)',
            notNull: true,
        },
        file_size_bytes: {
            type: 'bigint',
            notNull: true,
        },
        checksum_sha256: {
            type: 'char(64)',
            notNull: true,
        },
        status: {
            type: 'varchar(20)',
            notNull: true,
            default: 'pending',
        },
        is_current: {
            type: 'boolean',
            notNull: true,
            default: false,
        },
        created_by: {
            type: 'uuid',
            notNull: true,
            references: '"users"(id)',
            onDelete: 'RESTRICT',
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

    pgm.addConstraint(
        'document_versions',
        'document_versions_document_fk',
        {
            foreignKeys: {
                columns: ['business_id', 'document_id'],
                references: 'documents(business_id, id)',
                onDelete: 'CASCADE',
            },
        }
    );

    pgm.addConstraint(
        'document_versions',
        'document_versions_business_id_id_unique',
        {
            unique: ['business_id', 'id'],
        },
    );

    pgm.addConstraint(
        'document_versions',
        'document_versions_number_unique',
        {
            unique: ['business_id', 'document_id', 'version_number'],
        },
    );

    pgm.addConstraint(
        'document_versions',
        'document_versions_number_check',
        {
            check: 'version_number > 0',
        },
    );

    pgm.addConstraint(
        'document_versions',
        'document_versions_filename_not_empty',
        {
            check: "length(trim(original_filename)) > 0",
        },
    );

    pgm.addConstraint(
        'document_versions',
        'document_versions_storage_key_not_empty',
        {
            check: "length(trim(storage_key)) > 0",
        },
    );

    pgm.addConstraint(
        'document_versions',
        'document_versions_file_size_check',
        {
            check: 'file_size_bytes > 0',
        },
    );

    pgm.addConstraint(
        'document_versions',
        'document_versions_checksum_check',
        {
            check: "checksum_sha256 ~ '^[a-fA-F0-9]{64}$'",
        },
    );

    pgm.addConstraint(
        'document_versions',
        'document_versions_status_check',
        {
            check: `
        status IN (
          'pending',
          'processing',
          'ready',
          'failed',
          'superseded'
        )
      `,
        },
    );

    pgm.addConstraint(
        'document_versions',
        'document_versions_current_must_be_ready',
        "CHECK (NOT is_current OR status = 'ready')",
    );

    pgm.createIndex(
        'document_versions',
        ['business_id', 'document_id', 'version_number'],
    );

    pgm.createIndex(
        'document_versions',
        ['business_id', 'document_id'],
        {
            name: 'document_versions_one_current',
            unique: true,
            where: 'is_current = true',
        },
    );

    pgm.createIndex(
        'document_versions',
        ['business_id', 'status'],
    );

    // --------------------------------------------------
    // 3. INGESTION JOBS
    // Tracks parsing, chunking, embedding and indexing.
    // --------------------------------------------------

    pgm.createTable('ingestion_jobs', {
        id: {
            type: 'uuid',
            primaryKey: true,
            default: pgm.func('gen_random_uuid()'),
        },
        business_id: {
            type: 'uuid',
            notNull: true,
        },
        document_version_id: {
            type: 'uuid',
            notNull: true,
        },
        status: {
            type: 'varchar(20)',
            notNull: true,
            default: 'queued',
        },
        attempt_count: {
            type: 'integer',
            notNull: true,
            default: 0,
        },
        max_attempts: {
            type: 'integer',
            notNull: true,
            default: 3,
        },
        available_at: {
            type: 'timestamptz',
            notNull: true,
            default: pgm.func('current_timestamp'),
        },
        started_at: {
            type: 'timestamptz',
            notNull: false,
        },
        completed_at: {
            type: 'timestamptz',
            notNull: false,
        },
        error_code: {
            type: 'varchar(100)',
            notNull: false,
        },
        error_message: {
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

    pgm.addConstraint(
        'ingestion_jobs',
        'ingestion_jobs_version_fk',
        {
            foreignKeys: {
                columns: ['business_id', 'document_version_id'],
                references: 'document_versions(business_id, id)',
                onDelete: 'CASCADE',
            },
        },
    );

    pgm.addConstraint(
        'ingestion_jobs',
        'ingestion_jobs_status_check',
        {
            check: `
        status IN (
          'queued',
          'processing',
          'completed',
          'failed',
          'cancelled'
        )
      `,
        },
    );

    pgm.addConstraint(
        'ingestion_jobs',
        'ingestion_jobs_attempt_count_check',
        {
            check: 'attempt_count >= 0 AND max_attempts > 0 AND attempt_count <= max_attempts',
        },
    );

    pgm.addConstraint(
        'ingestion_jobs',
        'ingestion_jobs_completion_check',
        {
            check: `
        (status = 'completed' AND completed_at IS NOT NULL)
        OR
        (status <> 'completed' AND completed_at IS NULL)
      `,
        },
    );

    pgm.createIndex(
        'ingestion_jobs',
        ['business_id', 'document_version_id'],
    );

    pgm.createIndex(
        'ingestion_jobs',
        ['available_at'],
        {
            name: 'ingestion_jobs_queued_available',
            where: "status = 'queued'",
        },
    );

    pgm.createIndex(
        'ingestion_jobs',
        ['business_id', 'created_at'],
    );

    // Prevent multiple simultaneously active jobs for one version.
    pgm.createIndex(
        'ingestion_jobs',
        ['business_id', 'document_version_id'],
        {
            name: 'ingestion_jobs_one_active_per_version',
            unique: true,
            where: "status IN ('queued', 'processing')",
        },
    );

    // --------------------------------------------------
    // 4. DOCUMENT CHUNKS
    // PostgreSQL keeps canonical chunk text and metadata.
    // Qdrant stores vectors and searchable payloads.
    // --------------------------------------------------

    pgm.createTable('document_chunks', {
        id: {
            type: 'uuid',
            primaryKey: true,
            default: pgm.func('gen_random_uuid()'),
        },
        business_id: {
            type: 'uuid',
            notNull: true,
        },
        document_version_id: {
            type: 'uuid',
            notNull: true,
        },
        chunk_index: {
            type: 'integer',
            notNull: true,
        },
        content: {
            type: 'text',
            notNull: true,
        },
        token_count: {
            type: 'integer',
            notNull: true,
        },
        qdrant_point_id: {
            type: 'uuid',
            notNull: true,
        },
        embedding_model: {
            type: 'varchar(150)',
            notNull: true,
        },
        metadata: {
            type: 'jsonb',
            notNull: true,
            default: pgm.func("'{}'::jsonb"),
        },
        created_at: {
            type: 'timestamptz',
            notNull: true,
            default: pgm.func('current_timestamp'),
        },
    });

    pgm.addConstraint(
        'document_chunks',
        'document_chunks_version_fk',
        {
            foreignKeys: {
                columns: ['business_id', 'document_version_id'],
                references: 'document_versions(business_id, id)',
                onDelete: 'CASCADE',
            },
        },
    );

    pgm.addConstraint(
        'document_chunks',
        'document_chunks_index_check',
        {
            check: 'chunk_index >= 0',
        },
    );

    pgm.addConstraint(
        'document_chunks',
        'document_chunks_token_count_check',
        {
            check: 'token_count > 0',
        },
    );

    pgm.addConstraint(
        'document_chunks',
        'document_chunks_content_not_empty',
        {
            check: "length(trim(content)) > 0",
        },
    );

    pgm.addConstraint(
        'document_chunks',
        'document_chunks_metadata_object',
        {
            check: "jsonb_typeof(metadata) = 'object'",
        },
    );

    pgm.addConstraint(
        'document_chunks',
        'document_chunks_version_index_unique',
        {
            unique: ['document_version_id', 'chunk_index'],
        },
    );

    pgm.addConstraint(
        'document_chunks',
        'document_chunks_qdrant_point_unique',
        {
            unique: ['qdrant_point_id'],
        },
    );

    pgm.createIndex(
        'document_chunks',
        ['business_id', 'document_version_id'],
    );

    // --------------------------------------------------
    // 5. UPDATED_AT TRIGGERS
    // Reuse the function created in migration 002.
    // --------------------------------------------------

    for (const table of [
        'documents',
        'document_versions',
        'ingestion_jobs',
    ]) {
        pgm.createTrigger(table, `trg_${table}_updated_at`, {
            when: 'BEFORE',
            operation: 'UPDATE',
            function: 'set_updated_at_timestamp',
            level: 'ROW',
        });
    }
};

export const down = (pgm: MigrationBuilder): void => {
    for (const table of [
        'documents',
        'document_versions',
        'ingestion_jobs',
    ]) {
        pgm.dropTrigger(table, `trg_${table}_updated_at`, {
            ifExists: true,
        });
    }

    pgm.dropTable('document_chunks');
    pgm.dropTable('ingestion_jobs');
    pgm.dropTable('document_versions');
    pgm.dropTable('documents');
};
