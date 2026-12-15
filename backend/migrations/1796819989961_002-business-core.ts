import type { MigrationBuilder } from 'node-pg-migrate';

export const up = (pgm: MigrationBuilder): void => {
  // --------------------------------------------------
  // 1. BUSINESSES
  // --------------------------------------------------

  pgm.createTable('businesses', {
    id: {
      type: 'uuid',
      primaryKey: true,
      default: pgm.func('gen_random_uuid()'),
    },
    name: {
      type: 'varchar(160)',
      notNull: true,
    },
    slug: {
      type: 'varchar(180)',
      notNull: true,
      unique: true,
    },
    timezone: {
      type: 'varchar(64)',
      notNull: true,
      default: 'UTC',
    },
    status: {
      type: 'varchar(30)',
      notNull: true,
      default: 'pending_setup',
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

  pgm.addConstraint('businesses', 'businesses_name_not_empty', {
    check: "length(trim(name)) > 0",
  });

  pgm.addConstraint('businesses', 'businesses_slug_format', {
    check: "slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'",
  });

  pgm.addConstraint('businesses', 'businesses_timezone_not_empty', {
    check: "length(trim(timezone)) > 0",
  });

  pgm.addConstraint('businesses', 'businesses_status_check', {
    check: "status IN ('pending_setup', 'active', 'suspended', 'archived')",
  });

  pgm.createIndex('businesses', 'created_by');

  // --------------------------------------------------
  // 2. BUSINESS MEMBERS
  // --------------------------------------------------

  pgm.createTable('business_members', {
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
    user_id: {
      type: 'uuid',
      notNull: true,
      references: '"users"(id)',
      onDelete: 'CASCADE',
    },
    role: {
      type: 'varchar(30)',
      notNull: true,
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

  pgm.addConstraint('business_members', 'business_members_unique_user', {
    unique: ['business_id', 'user_id'],
  });

  pgm.addConstraint('business_members', 'business_members_role_check', {
    check: "role IN ('owner', 'admin', 'member')",
  });

  pgm.addConstraint('business_members', 'business_members_status_check', {
    check: "status IN ('active', 'invited', 'suspended')",
  });

  pgm.createIndex('business_members', 'user_id');

  pgm.createIndex('business_members', ['business_id', 'status']);

  // At most one active owner per business.
  pgm.createIndex('business_members', 'business_id', {
    name: 'business_members_one_active_owner',
    unique: true,
    where: "role = 'owner' AND status = 'active'",
  });

  // --------------------------------------------------
  // 3. BUSINESS PROFILES
  // --------------------------------------------------

  pgm.createTable('business_profiles', {
    id: {
      type: 'uuid',
      primaryKey: true,
      default: pgm.func('gen_random_uuid()'),
    },
    business_id: {
      type: 'uuid',
      notNull: true,
      unique: true,
      references: '"businesses"(id)',
      onDelete: 'CASCADE',
    },
    description: {
      type: 'text',
      notNull: false,
    },
    website_url: {
      type: 'varchar(2048)',
      notNull: false,
    },
    industry: {
      type: 'varchar(120)',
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

  // --------------------------------------------------
  // 4. BUSINESS SERVICES
  // --------------------------------------------------

  pgm.createTable('business_services', {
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
    name: {
      type: 'varchar(160)',
      notNull: true,
    },
    description: {
      type: 'text',
      notNull: false,
    },
    price: {
      type: 'numeric(12,2)',
      notNull: false,
    },
    currency: {
      type: 'varchar(3)',
      notNull: true,
      default: 'INR',
    },
    duration_minutes: {
      type: 'integer',
      notNull: false,
    },
    is_active: {
      type: 'boolean',
      notNull: true,
      default: true,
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

  pgm.addConstraint('business_services', 'business_services_name_not_empty', {
    check: "length(trim(name)) > 0",
  });

  pgm.addConstraint('business_services', 'business_services_price_check', {
    check: 'price IS NULL OR price >= 0',
  });

  pgm.addConstraint('business_services', 'business_services_currency_check', {
    check: "currency ~ '^[A-Z]{3}$'",
  });

  pgm.addConstraint('business_services', 'business_services_duration_check', {
    check: 'duration_minutes IS NULL OR duration_minutes > 0',
  });

  pgm.createIndex('business_services', ['business_id', 'is_active']);

  // --------------------------------------------------
  // 5. BUSINESS HOURS
  // --------------------------------------------------

  pgm.createTable('business_hours', {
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
    day_of_week: {
      type: 'smallint',
      notNull: true,
    },
    opens_at: {
      type: 'time',
      notNull: true,
    },
    closes_at: {
      type: 'time',
      notNull: true,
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

  pgm.addConstraint('business_hours', 'business_hours_day_check', {
    check: 'day_of_week BETWEEN 0 AND 6',
  });

  pgm.addConstraint('business_hours', 'business_hours_interval_check', {
    check: 'opens_at < closes_at',
  });

  pgm.addConstraint('business_hours', 'business_hours_unique_interval', {
    unique: ['business_id', 'day_of_week', 'opens_at', 'closes_at'],
  });

  pgm.createIndex('business_hours', [
    'business_id',
    'day_of_week',
    'opens_at',
  ]);

  // Day convention: 0 = Sunday, 1 = Monday ... 6 = Saturday.
  // Multiple rows per day represent multiple opening intervals.
  // No rows for a day means the business is closed that day.
  // Overnight hours must be represented as intervals across two days.

  // --------------------------------------------------
  // 6. BUSINESS CONTACTS
  // --------------------------------------------------

  pgm.createTable('business_contacts', {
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
    contact_type: {
      type: 'varchar(30)',
      notNull: true,
    },
    label: {
      type: 'varchar(100)',
      notNull: false,
    },
    value: {
      type: 'varchar(2048)',
      notNull: true,
    },
    is_primary: {
      type: 'boolean',
      notNull: true,
      default: false,
    },
    is_public: {
      type: 'boolean',
      notNull: true,
      default: true,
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

  pgm.addConstraint('business_contacts', 'business_contacts_type_check', {
    check: `
      contact_type IN (
        'phone',
        'email',
        'website',
        'address',
        'whatsapp',
        'booking_url',
        'other'
      )
    `,
  });

  pgm.addConstraint('business_contacts', 'business_contacts_value_not_empty', {
    check: "length(trim(value)) > 0",
  });

  pgm.createIndex('business_contacts', ['business_id', 'contact_type']);

  pgm.createIndex('business_contacts', ['business_id', 'contact_type'], {
    name: 'business_contacts_one_primary_per_type',
    unique: true,
    where: 'is_primary = true',
  });

  // --------------------------------------------------
  // 7. AUTOMATIC UPDATED_AT
  // --------------------------------------------------

  pgm.sql(`
    CREATE OR REPLACE FUNCTION set_updated_at_timestamp()
    RETURNS TRIGGER AS $$
    BEGIN
      NEW.updated_at = CURRENT_TIMESTAMP;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);

  const timestampTables = [
    'users',
    'businesses',
    'business_members',
    'business_profiles',
    'business_services',
    'business_hours',
    'business_contacts',
  ];

  for (const table of timestampTables) {
    pgm.createTrigger(table, `trg_${table}_updated_at`, {
      when: 'BEFORE',
      operation: 'UPDATE',
      function: 'set_updated_at_timestamp',
      level: 'ROW',
    });
  }
};

export const down = (pgm: MigrationBuilder): void => {
  // Remove triggers first.
  const timestampTables = [
    'users',
    'businesses',
    'business_members',
    'business_profiles',
    'business_services',
    'business_hours',
    'business_contacts',
  ];

  for (const table of timestampTables) {
    pgm.dropTrigger(table, `trg_${table}_updated_at`, {
      ifExists: true,
    });
  }

  pgm.dropFunction('set_updated_at_timestamp', [], {
    ifExists: true,
  });

  // Drop tables in reverse dependency order.
  pgm.dropTable('business_contacts');
  pgm.dropTable('business_hours');
  pgm.dropTable('business_services');
  pgm.dropTable('business_profiles');
  pgm.dropTable('business_members');
  pgm.dropTable('businesses');
};