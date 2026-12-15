
import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  // Required for tenant-safe references to document chunks.
  pgm.addConstraint(
    'document_chunks',
    'document_chunks_business_id_id_unique',
    'UNIQUE (business_id, id)',
  );

  // 1. Conversations
  pgm.createTable('conversations', {
    id: {
      type: 'uuid',
      primaryKey: true,
      notNull: true,
      default: pgm.func('gen_random_uuid()'),
    },
    business_id: {
      type: 'uuid',
      notNull: true,
      references: 'businesses(id)',
      onDelete: 'CASCADE',
    },
    created_by: {
      type: 'uuid',
      references: 'users(id)',
      onDelete: 'SET NULL',
    },
    title: {
      type: 'varchar(200)',
    },
    status: {
      type: 'varchar(20)',
      notNull: true,
      default: 'active',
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
    'conversations',
    'conversations_business_id_id_unique',
    'UNIQUE (business_id, id)',
  );

  pgm.addConstraint(
    'conversations',
    'conversations_status_check',
    "CHECK (status IN ('active', 'archived'))",
  );

  pgm.addConstraint(
    'conversations',
    'conversations_title_check',
    'CHECK (title IS NULL OR length(trim(title)) > 0)',
  );

  pgm.createIndex('conversations', ['business_id', 'created_at'], {
    name: 'conversations_business_created_at_idx',
  });

  pgm.createIndex('conversations', ['business_id', 'status', 'created_at'], {
    name: 'conversations_business_status_created_at_idx',
  });

  // 2. Messages
  pgm.createTable('messages', {
    id: {
      type: 'uuid',
      primaryKey: true,
      notNull: true,
      default: pgm.func('gen_random_uuid()'),
    },
    business_id: {
      type: 'uuid',
      notNull: true,
    },
    conversation_id: {
      type: 'uuid',
      notNull: true,
    },
    role: {
      type: 'varchar(20)',
      notNull: true,
    },
    content: {
      type: 'text',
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
    'messages',
    'messages_business_id_id_unique',
    'UNIQUE (business_id, id)',
  );

  pgm.addConstraint(
    'messages',
    'messages_conversation_fk',
    `FOREIGN KEY (business_id, conversation_id)
     REFERENCES conversations (business_id, id)
     ON DELETE CASCADE`,
  );

  pgm.addConstraint(
    'messages',
    'messages_role_check',
    "CHECK (role IN ('user', 'assistant'))",
  );

  pgm.addConstraint(
    'messages',
    'messages_content_check',
    'CHECK (length(trim(content)) > 0)',
  );

  pgm.addConstraint(
    'messages',
    'messages_metadata_object_check',
    "CHECK (jsonb_typeof(metadata) = 'object')",
  );

  pgm.createIndex('messages', ['business_id', 'conversation_id', 'created_at'], {
    name: 'messages_business_conversation_created_at_idx',
  });

  // 3. Retrieved document sources for assistant messages
  pgm.createTable('message_sources', {
    id: {
      type: 'uuid',
      primaryKey: true,
      notNull: true,
      default: pgm.func('gen_random_uuid()'),
    },
    business_id: {
      type: 'uuid',
      notNull: true,
    },
    message_id: {
      type: 'uuid',
      notNull: true,
    },
    document_chunk_id: {
      type: 'uuid',
      notNull: true,
    },
    source_rank: {
      type: 'integer',
      notNull: true,
    },
    retrieval_score: {
      type: 'numeric(12, 8)',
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
    'message_sources',
    'message_sources_message_fk',
    `FOREIGN KEY (business_id, message_id)
     REFERENCES messages (business_id, id)
     ON DELETE CASCADE`,
  );

  pgm.addConstraint(
    'message_sources',
    'message_sources_document_chunk_fk',
    `FOREIGN KEY (business_id, document_chunk_id)
     REFERENCES document_chunks (business_id, id)
     ON DELETE CASCADE`,
  );

  pgm.addConstraint(
    'message_sources',
    'message_sources_rank_check',
    'CHECK (source_rank > 0)',
  );

  pgm.addConstraint(
    'message_sources',
    'message_sources_metadata_object_check',
    "CHECK (jsonb_typeof(metadata) = 'object')",
  );

  pgm.addConstraint(
    'message_sources',
    'message_sources_message_rank_unique',
    'UNIQUE (message_id, source_rank)',
  );

  pgm.createIndex('message_sources', ['business_id', 'message_id', 'source_rank'], {
    name: 'message_sources_business_message_rank_idx',
  });

  pgm.createIndex('message_sources', ['business_id', 'document_chunk_id'], {
    name: 'message_sources_business_chunk_idx',
  });

  // Updated-at trigger for conversations.
  pgm.createTrigger('conversations', 'conversations_updated_at_trigger', {
    when: 'BEFORE',
    operation: 'UPDATE',
    function: 'set_updated_at_timestamp',
    level: 'ROW',
  });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.dropTable('message_sources');
  pgm.dropTable('messages');
  pgm.dropTable('conversations');

  pgm.dropConstraint(
    'document_chunks',
    'document_chunks_business_id_id_unique',
  );
}
