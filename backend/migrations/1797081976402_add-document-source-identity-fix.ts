
import type { ColumnDefinitions, MigrationBuilder } from 'node-pg-migrate';

export const shorthands: ColumnDefinitions | undefined = undefined;

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    ALTER TABLE documents
      ADD COLUMN IF NOT EXISTS source_system TEXT,
      ADD COLUMN IF NOT EXISTS source_id TEXT;

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'documents_source_identity_pair_check'
      ) THEN
        ALTER TABLE documents
          ADD CONSTRAINT documents_source_identity_pair_check
          CHECK (
            (source_system IS NULL AND source_id IS NULL)
            OR
            (source_system IS NOT NULL AND source_id IS NOT NULL)
          );
      END IF;
    END
    $$;

    CREATE UNIQUE INDEX IF NOT EXISTS
      documents_knowledge_space_source_identity_uidx
    ON documents (knowledge_space_id, source_system, source_id)
    WHERE source_system IS NOT NULL AND source_id IS NOT NULL;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    DROP INDEX IF EXISTS documents_knowledge_space_source_identity_uidx;

    ALTER TABLE documents
      DROP CONSTRAINT IF EXISTS documents_source_identity_pair_check,
      DROP COLUMN IF EXISTS source_system,
      DROP COLUMN IF EXISTS source_id;
  `);
}
