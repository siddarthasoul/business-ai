import type { ColumnDefinitions, MigrationBuilder } from 'node-pg-migrate';

export const shorthands: ColumnDefinitions | undefined = undefined;

export async function up(pgm: MigrationBuilder): Promise<void> {

    pgm.createTable('users', {
        id: {
            type: 'uuid',
            primaryKey: true,
            default: pgm.func('gen_random_uuid()'),
        },
        email: {
            type: 'varchar(255)',
            notNull: true,
            unique: true,
        },
        password_hash: {
            type: 'varchar(255)',
            notNull: true,
        },
        full_name: {
            type: 'varchar(120)',
            notNull: true,
        },
        status: {
            type: 'varchar(30)',
            notNull: true,
            default: 'pending_verification',
        },
        email_verified_at: {
            type: 'timestamptz',
        },
        last_login_at: {
            type: 'timestamptz',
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

    pgm.addConstraint('users', 'users_email_lowercase_check', {
        check: 'email = lower(email)',
    });

    pgm.addConstraint('users', 'users_status_check', {
        check: "status IN ('pending_verification', 'active', 'suspended')",
    });


    pgm.createTable('user_sessions', {
        id: {
            type: 'uuid',
            primaryKey: true,
            default: pgm.func('gen_random_uuid()'),
        },
        user_id: {
            type: 'uuid',
            notNull: true,
            references: '"users"',
            onDelete: 'CASCADE',
        },
        token_hash: {
            type: 'char(64)',
            notNull: true,
            unique: true,
        },
        token_family_id: {
            type: 'uuid',
            notNull: true,
        },
        expires_at: {
            type: 'timestamptz',
            notNull: true,
        },
        last_used_at: {
            type: 'timestamptz',
        },
        revoked_at: {
            type: 'timestamptz',
        },
        replaced_by_session_id: {
            type: 'uuid',
            references: '"user_sessions"',
            onDelete: 'SET NULL',
        },
        created_at: {
            type: 'timestamptz',
            notNull: true,
            default: pgm.func('current_timestamp'),
        },
    });

    pgm.addConstraint('user_sessions', 'user_sessions_expiry_check', {
        check: 'expires_at > created_at',
    });

    // Query indexes
    pgm.createIndex('user_sessions', 'user_id');
    pgm.createIndex('user_sessions', 'token_family_id');

    pgm.createIndex('user_sessions', 'expires_at', {
        where: 'revoked_at IS NULL',
    });
}

export async function down(pgm: MigrationBuilder): Promise<void> {
    pgm.dropTable('user_sessions');
    pgm.dropTable('users');
}