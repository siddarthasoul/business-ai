import type { MigrationBuilder } from 'node-pg-migrate';

export async function up(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    CREATE TABLE service_credentials (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      knowledge_space_id uuid NOT NULL
        REFERENCES knowledge_spaces(id) ON DELETE CASCADE,

      name varchar(100) NOT NULL,
      key_prefix varchar(16) NOT NULL,
      secret_hash char(64) NOT NULL UNIQUE,

      status varchar(20) NOT NULL DEFAULT 'active',
      expires_at timestamptz,
      last_used_at timestamptz,
      revoked_at timestamptz,

      created_at timestamptz NOT NULL DEFAULT current_timestamp,
      updated_at timestamptz NOT NULL DEFAULT current_timestamp,

      CONSTRAINT service_credentials_name_check
        CHECK (length(trim(name)) > 0),

      CONSTRAINT service_credentials_prefix_check
        CHECK (length(key_prefix) >= 8),

      CONSTRAINT service_credentials_hash_check
        CHECK (secret_hash ~ '^[a-f0-9]{64}$'),

      CONSTRAINT service_credentials_status_check
        CHECK (status IN ('active', 'revoked')),

      CONSTRAINT service_credentials_revocation_check
        CHECK (
          (status = 'active' AND revoked_at IS NULL)
          OR
          (status = 'revoked' AND revoked_at IS NOT NULL)
        )
    );

    CREATE INDEX service_credentials_space_status_idx
      ON service_credentials(knowledge_space_id, status);

    CREATE INDEX service_credentials_expiry_idx
      ON service_credentials(expires_at)
      WHERE status = 'active';

    CREATE TRIGGER service_credentials_updated_at_trigger
      BEFORE UPDATE ON service_credentials
      FOR EACH ROW EXECUTE FUNCTION set_updated_at_timestamp();
  `);
}

export async function down(pgm: MigrationBuilder): Promise<void> {
  pgm.sql(`
    DROP TABLE service_credentials;
  `);
}
