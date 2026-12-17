import type { MigrationContext } from '../migrator.js';

/**
 * Operational tables: webhook de-duplication, durable background jobs, transactional
 * email ledger, audit trail, and the mock fulfillment provider's simulated state.
 */
export async function up({ context: sequelize }: MigrationContext) {
  await sequelize.query(`
    CREATE TABLE webhook_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      provider varchar(20) NOT NULL CHECK (provider IN ('stripe', 'printify', 'mock')),
      event_id varchar(255) NOT NULL,
      event_type varchar(100) NOT NULL,
      resource_id varchar(255),
      livemode boolean,
      status varchar(20) NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
      attempts integer NOT NULL DEFAULT 0,
      error text,
      -- Non-sensitive metadata only (ids, types, statuses). Full payloads are never stored.
      summary jsonb NOT NULL DEFAULT '{}'::jsonb,
      event_created_at timestamptz,
      received_at timestamptz NOT NULL DEFAULT now(),
      processed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (provider, event_id)
    );
    CREATE INDEX webhook_events_received_idx ON webhook_events (received_at);

    CREATE TABLE background_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      type varchar(60) NOT NULL,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      status varchar(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'dead', 'cancelled')),
      priority integer NOT NULL DEFAULT 100,
      run_at timestamptz NOT NULL DEFAULT now(),
      attempts integer NOT NULL DEFAULT 0,
      max_attempts integer NOT NULL DEFAULT 8,
      unique_key varchar(200) UNIQUE,
      locked_by varchar(100),
      locked_at timestamptz,
      lock_expires_at timestamptz,
      last_error text,
      completed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX background_jobs_ready_idx ON background_jobs (priority, run_at) WHERE status = 'pending';
    CREATE INDEX background_jobs_running_idx ON background_jobs (lock_expires_at) WHERE status = 'running';
    CREATE INDEX background_jobs_type_status_idx ON background_jobs (type, status);

    CREATE TABLE email_notifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid REFERENCES orders(id) ON DELETE SET NULL,
      type varchar(60) NOT NULL,
      category varchar(20) NOT NULL DEFAULT 'transactional' CHECK (category IN ('transactional', 'internal')),
      recipient varchar(320) NOT NULL,
      subject varchar(300) NOT NULL,
      dedupe_key varchar(200) NOT NULL UNIQUE,
      status varchar(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'suppressed')),
      provider varchar(20),
      provider_message_id varchar(255),
      attempts integer NOT NULL DEFAULT 0,
      last_error text,
      payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      sent_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX email_notifications_order_idx ON email_notifications (order_id);

    CREATE TABLE audit_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      actor_type varchar(20) NOT NULL CHECK (actor_type IN ('admin', 'system', 'webhook', 'customer')),
      actor_id varchar(100),
      action varchar(100) NOT NULL,
      entity_type varchar(50) NOT NULL,
      entity_id varchar(100),
      data jsonb NOT NULL DEFAULT '{}'::jsonb,
      ip_address varchar(64),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id);
    CREATE INDEX audit_logs_created_idx ON audit_logs (created_at);

    -- Simulated provider state used ONLY when FULFILLMENT_MODE=mock. Clearly separate from real data.
    CREATE TABLE mock_provider_orders (
      id varchar(64) PRIMARY KEY,
      external_reference varchar(100) NOT NULL UNIQUE,
      state jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

export async function down({ context: sequelize }: MigrationContext) {
  await sequelize.query(`
    DROP TABLE IF EXISTS mock_provider_orders;
    DROP TABLE IF EXISTS audit_logs;
    DROP TABLE IF EXISTS email_notifications;
    DROP TABLE IF EXISTS background_jobs;
    DROP TABLE IF EXISTS webhook_events;
  `);
}
