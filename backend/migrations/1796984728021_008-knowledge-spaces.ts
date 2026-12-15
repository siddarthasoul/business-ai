import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    DO $$
    DECLARE
      t text;
      row_count bigint;
    BEGIN
      FOREACH t IN ARRAY ARRAY[
        'documents',
        'document_versions',
        'document_chunks',
        'ingestion_jobs',
        'job_outbox',
        'conversations',
        'messages',
        'message_sources',
        'user_sessions',
        'business_contacts',
        'business_hours',
        'business_services',
        'business_profiles',
        'business_members',
        'businesses',
        'users'
      ]
      LOOP
        EXECUTE format('SELECT count(*) FROM %I', t) INTO row_count;

        IF row_count > 0 THEN
          RAISE EXCEPTION
            'Migration 008 stopped: table % contains % rows. Migrate existing data explicitly first.',
            t, row_count;
        END IF;
      END LOOP;
    END $$;

    CREATE TABLE knowledge_spaces (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      slug varchar(80) NOT NULL UNIQUE,
      name varchar(120) NOT NULL,
      description text,
      status varchar(20) NOT NULL DEFAULT 'active',
      created_at timestamptz NOT NULL DEFAULT current_timestamp,
      updated_at timestamptz NOT NULL DEFAULT current_timestamp,
      CONSTRAINT knowledge_spaces_slug_check
        CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
      CONSTRAINT knowledge_spaces_name_check
        CHECK (length(trim(name)) > 0),
      CONSTRAINT knowledge_spaces_status_check
        CHECK (status IN ('active', 'disabled'))
    );

    INSERT INTO knowledge_spaces (slug, name, description)
    VALUES
      ('portfolio', 'Portfolio', 'Personal profile, skills, projects and contact information'),
      ('inkline', 'Inkline', 'Published articles, thoughts and ideas');

    -- Add the new ownership column to every RAG table.
    ALTER TABLE documents ADD COLUMN knowledge_space_id uuid;
    ALTER TABLE document_versions ADD COLUMN knowledge_space_id uuid;
    ALTER TABLE document_chunks ADD COLUMN knowledge_space_id uuid;
    ALTER TABLE ingestion_jobs ADD COLUMN knowledge_space_id uuid;
    ALTER TABLE job_outbox ADD COLUMN knowledge_space_id uuid;
    ALTER TABLE conversations ADD COLUMN knowledge_space_id uuid;
    ALTER TABLE messages ADD COLUMN knowledge_space_id uuid;
    ALTER TABLE message_sources ADD COLUMN knowledge_space_id uuid;

    -- The existing tables are empty, so no legacy ownership is inferred.
    ALTER TABLE documents ALTER COLUMN knowledge_space_id SET NOT NULL;
    ALTER TABLE document_versions ALTER COLUMN knowledge_space_id SET NOT NULL;
    ALTER TABLE document_chunks ALTER COLUMN knowledge_space_id SET NOT NULL;
    ALTER TABLE ingestion_jobs ALTER COLUMN knowledge_space_id SET NOT NULL;
    ALTER TABLE job_outbox ALTER COLUMN knowledge_space_id SET NOT NULL;
    ALTER TABLE conversations ALTER COLUMN knowledge_space_id SET NOT NULL;
    ALTER TABLE messages ALTER COLUMN knowledge_space_id SET NOT NULL;
    ALTER TABLE message_sources ALTER COLUMN knowledge_space_id SET NOT NULL;

    -- Remove old B2B ownership. CASCADE removes old dependent constraints
    -- and indexes; the new space-scoped constraints are recreated below.
    ALTER TABLE message_sources DROP COLUMN business_id CASCADE;
    ALTER TABLE messages DROP COLUMN business_id CASCADE;
    ALTER TABLE conversations DROP COLUMN business_id CASCADE;
    ALTER TABLE job_outbox DROP COLUMN business_id CASCADE;
    ALTER TABLE ingestion_jobs DROP COLUMN business_id CASCADE;
    ALTER TABLE document_chunks DROP COLUMN business_id CASCADE;
    ALTER TABLE document_versions DROP COLUMN business_id CASCADE;
    ALTER TABLE documents DROP COLUMN business_id CASCADE;

    -- Application user accounts are owned by the Portfolio and Inkline apps.
    ALTER TABLE documents DROP COLUMN created_by CASCADE;
    ALTER TABLE document_versions DROP COLUMN created_by CASCADE;
    ALTER TABLE conversations DROP COLUMN created_by CASCADE;

    -- Space ownership foreign keys.
    ALTER TABLE documents
      ADD CONSTRAINT documents_knowledge_space_fk
      FOREIGN KEY (knowledge_space_id)
      REFERENCES knowledge_spaces(id) ON DELETE CASCADE;

    ALTER TABLE documents
      ADD CONSTRAINT documents_space_id_unique
      UNIQUE (knowledge_space_id, id);

    ALTER TABLE document_versions
      ADD CONSTRAINT document_versions_knowledge_space_fk
      FOREIGN KEY (knowledge_space_id)
      REFERENCES knowledge_spaces(id) ON DELETE CASCADE;

    ALTER TABLE document_versions
      ADD CONSTRAINT document_versions_space_id_unique
      UNIQUE (knowledge_space_id, id);

    ALTER TABLE document_versions
      ADD CONSTRAINT document_versions_document_fk
      FOREIGN KEY (knowledge_space_id, document_id)
      REFERENCES documents(knowledge_space_id, id) ON DELETE CASCADE;

    ALTER TABLE document_versions
      ADD CONSTRAINT document_versions_space_number_unique
      UNIQUE (knowledge_space_id, document_id, version_number);

    CREATE UNIQUE INDEX document_versions_space_one_current
      ON document_versions(knowledge_space_id, document_id)
      WHERE is_current = TRUE;

    ALTER TABLE document_chunks
      ADD CONSTRAINT document_chunks_knowledge_space_fk
      FOREIGN KEY (knowledge_space_id)
      REFERENCES knowledge_spaces(id) ON DELETE CASCADE;

    ALTER TABLE document_chunks
      ADD CONSTRAINT document_chunks_space_id_unique
      UNIQUE (knowledge_space_id, id);

    ALTER TABLE document_chunks
      ADD CONSTRAINT document_chunks_version_fk
      FOREIGN KEY (knowledge_space_id, document_version_id)
      REFERENCES document_versions(knowledge_space_id, id) ON DELETE CASCADE;

    ALTER TABLE ingestion_jobs
      ADD CONSTRAINT ingestion_jobs_knowledge_space_fk
      FOREIGN KEY (knowledge_space_id)
      REFERENCES knowledge_spaces(id) ON DELETE CASCADE;

    ALTER TABLE ingestion_jobs
      ADD CONSTRAINT ingestion_jobs_space_id_unique
      UNIQUE (knowledge_space_id, id);

    ALTER TABLE ingestion_jobs
      ADD CONSTRAINT ingestion_jobs_version_fk
      FOREIGN KEY (knowledge_space_id, document_version_id)
      REFERENCES document_versions(knowledge_space_id, id) ON DELETE CASCADE;

    ALTER TABLE job_outbox
      ADD CONSTRAINT job_outbox_knowledge_space_fk
      FOREIGN KEY (knowledge_space_id)
      REFERENCES knowledge_spaces(id) ON DELETE CASCADE;

    ALTER TABLE job_outbox
      ADD CONSTRAINT job_outbox_ingestion_job_fk
      FOREIGN KEY (knowledge_space_id, ingestion_job_id)
      REFERENCES ingestion_jobs(knowledge_space_id, id) ON DELETE CASCADE;

    ALTER TABLE job_outbox
      ADD CONSTRAINT job_outbox_space_job_event_unique
      UNIQUE (knowledge_space_id, ingestion_job_id, event_type);

    ALTER TABLE conversations
      ADD CONSTRAINT conversations_knowledge_space_fk
      FOREIGN KEY (knowledge_space_id)
      REFERENCES knowledge_spaces(id) ON DELETE CASCADE;

    ALTER TABLE conversations
      ADD CONSTRAINT conversations_space_id_unique
      UNIQUE (knowledge_space_id, id);

    ALTER TABLE messages
      ADD CONSTRAINT messages_knowledge_space_fk
      FOREIGN KEY (knowledge_space_id)
      REFERENCES knowledge_spaces(id) ON DELETE CASCADE;

    ALTER TABLE messages
      ADD CONSTRAINT messages_space_id_unique
      UNIQUE (knowledge_space_id, id);

    ALTER TABLE messages
      ADD CONSTRAINT messages_conversation_fk
      FOREIGN KEY (knowledge_space_id, conversation_id)
      REFERENCES conversations(knowledge_space_id, id) ON DELETE CASCADE;

    ALTER TABLE message_sources
      ADD CONSTRAINT message_sources_knowledge_space_fk
      FOREIGN KEY (knowledge_space_id)
      REFERENCES knowledge_spaces(id) ON DELETE CASCADE;

    ALTER TABLE message_sources
      ADD CONSTRAINT message_sources_message_fk
      FOREIGN KEY (knowledge_space_id, message_id)
      REFERENCES messages(knowledge_space_id, id) ON DELETE CASCADE;

    ALTER TABLE message_sources
      ADD CONSTRAINT message_sources_document_chunk_fk
      FOREIGN KEY (knowledge_space_id, document_chunk_id)
      REFERENCES document_chunks(knowledge_space_id, id) ON DELETE CASCADE;

    -- Recreate indexes lost with the old business_id columns.
    CREATE INDEX documents_space_status_created_idx
      ON documents(knowledge_space_id, status, created_at);

    CREATE INDEX document_versions_space_document_idx
      ON document_versions(knowledge_space_id, document_id);

    CREATE INDEX document_versions_space_status_idx
      ON document_versions(knowledge_space_id, status);

    CREATE INDEX document_chunks_space_version_idx
      ON document_chunks(knowledge_space_id, document_version_id);

    CREATE INDEX ingestion_jobs_queued_available_idx
      ON ingestion_jobs(available_at, created_at)
      WHERE status = 'queued';

    CREATE UNIQUE INDEX ingestion_jobs_active_version_unique
      ON ingestion_jobs(knowledge_space_id, document_version_id)
      WHERE status IN ('queued', 'processing');

    CREATE INDEX job_outbox_pending_available_idx
      ON job_outbox(available_at, created_at)
      WHERE status = 'pending';

    CREATE INDEX job_outbox_expired_lock_idx
      ON job_outbox(locked_until)
      WHERE status = 'processing';

    CREATE INDEX job_outbox_space_created_idx
      ON job_outbox(knowledge_space_id, created_at);

    CREATE INDEX conversations_space_created_idx
      ON conversations(knowledge_space_id, created_at);

    CREATE INDEX conversations_space_status_created_idx
      ON conversations(knowledge_space_id, status, created_at);

    CREATE INDEX messages_space_conversation_created_idx
      ON messages(knowledge_space_id, conversation_id, created_at);

    CREATE INDEX message_sources_space_message_rank_idx
      ON message_sources(knowledge_space_id, message_id, source_rank);

    CREATE INDEX message_sources_space_chunk_idx
      ON message_sources(knowledge_space_id, document_chunk_id);

    -- Remove obsolete standalone B2B application schema.
    DROP TABLE user_sessions CASCADE;
    DROP TABLE business_contacts CASCADE;
    DROP TABLE business_hours CASCADE;
    DROP TABLE business_services CASCADE;
    DROP TABLE business_profiles CASCADE;
    DROP TABLE business_members CASCADE;
    DROP TABLE businesses CASCADE;
    DROP TABLE users CASCADE;

    CREATE TRIGGER knowledge_spaces_updated_at_trigger
      BEFORE UPDATE ON knowledge_spaces
      FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    DO $$
    BEGIN
      RAISE EXCEPTION
        'Migration 008 is intentionally irreversible: it removes the old B2B schema. Restore from a database backup to reverse it.';
    END $$;
  `);
}
