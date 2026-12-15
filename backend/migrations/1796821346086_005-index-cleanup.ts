
import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  // The UNIQUE constraint already creates an equivalent B-tree index.
  // Remove only the redundant non-unique index.
  pgm.sql(`
    DROP INDEX public.document_versions_business_id_document_id_version_number_index;
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  // Restore the original index if this migration is rolled back.
  pgm.sql(`
    CREATE INDEX document_versions_business_id_document_id_version_number_index
    ON public.document_versions
    USING btree (business_id, document_id, version_number);
  `);
}
