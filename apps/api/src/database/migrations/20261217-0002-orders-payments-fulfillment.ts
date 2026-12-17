import type { MigrationContext } from '../migrator.js';

/**
 * Orders, immutable order-item snapshots, payments, refunds, fulfillment orders and shipments.
 */
export async function up({ context: sequelize }: MigrationContext) {
  await sequelize.query(`
    CREATE SEQUENCE order_number_seq START WITH 100001;

    CREATE TABLE orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_number varchar(24) NOT NULL UNIQUE,
      mode varchar(10) NOT NULL CHECK (mode IN ('mock', 'test', 'live')),
      sales_channel varchar(30) NOT NULL DEFAULT 'website',
      customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
      email varchar(320),
      customer_name varchar(200),
      phone varchar(40),
      shipping_address jsonb,
      currency char(3) NOT NULL,
      subtotal_cents integer NOT NULL CHECK (subtotal_cents >= 0),
      discount_cents integer NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
      shipping_cents integer NOT NULL CHECK (shipping_cents >= 0),
      tax_cents integer NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
      total_cents integer NOT NULL CHECK (total_cents >= 0),
      refunded_cents integer NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0),
      estimated_production_cost_cents integer NOT NULL DEFAULT 0,
      actual_production_cost_cents integer,
      estimated_fulfillment_shipping_cents integer,
      actual_fulfillment_shipping_cents integer,
      actual_fulfillment_tax_cents integer,
      processing_fee_cents integer,
      payment_status varchar(30) NOT NULL DEFAULT 'pending' CHECK (payment_status IN
        ('pending', 'paid', 'failed', 'expired', 'partially_refunded', 'refunded', 'disputed')),
      fulfillment_status varchar(30) NOT NULL DEFAULT 'not_submitted' CHECK (fulfillment_status IN
        ('not_submitted', 'awaiting_approval', 'submitted', 'in_production', 'partially_shipped',
         'shipped', 'delivered', 'failed', 'cancelled')),
      fulfillment_hold_reason varchar(120),
      fulfillment_attention text,
      checkout_idempotency_key varchar(100) UNIQUE,
      cart_hash char(64),
      checkout_session_id varchar(255) UNIQUE,
      checkout_url text,
      checkout_expires_at timestamptz,
      payment_intent_id varchar(255),
      paid_at timestamptz,
      expired_at timestamptz,
      cancelled_at timestamptz,
      tracking_token_hash char(64) UNIQUE,
      tracking_token_version integer NOT NULL DEFAULT 1,
      shipping_quote jsonb,
      discount_details jsonb,
      internal_notes text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT orders_total_consistent CHECK (total_cents = subtotal_cents - discount_cents + shipping_cents + tax_cents)
    );
    CREATE INDEX orders_payment_status_idx ON orders (payment_status);
    CREATE INDEX orders_fulfillment_status_idx ON orders (fulfillment_status);
    CREATE INDEX orders_created_at_idx ON orders (created_at);
    CREATE INDEX orders_customer_idx ON orders (customer_id);
    CREATE INDEX orders_email_idx ON orders (email);

    CREATE TABLE order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id uuid REFERENCES products(id) ON DELETE SET NULL,
      variant_id uuid REFERENCES product_variants(id) ON DELETE SET NULL,
      product_name varchar(200) NOT NULL,
      product_slug varchar(160),
      sku varchar(120),
      color_name varchar(100) NOT NULL,
      size varchar(20) NOT NULL,
      image_url text,
      quantity integer NOT NULL CHECK (quantity > 0),
      unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
      line_subtotal_cents integer NOT NULL CHECK (line_subtotal_cents >= 0),
      discount_cents integer NOT NULL DEFAULT 0,
      estimated_unit_cost_cents integer,
      actual_unit_cost_cents integer,
      actual_shipping_cost_cents integer,
      fulfillment_provider varchar(20) NOT NULL CHECK (fulfillment_provider IN ('printify', 'mock')),
      printify_shop_id varchar(40),
      external_product_id varchar(64),
      external_variant_id varchar(64),
      print_provider_id integer,
      external_line_item_id varchar(64),
      provider_line_status varchar(60),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT order_items_line_total CHECK (line_subtotal_cents = unit_price_cents * quantity)
    );
    CREATE INDEX order_items_order_idx ON order_items (order_id);
    CREATE INDEX order_items_product_idx ON order_items (product_id);

    CREATE TABLE payments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      provider varchar(20) NOT NULL CHECK (provider IN ('stripe', 'mock')),
      livemode boolean NOT NULL DEFAULT false,
      checkout_session_id varchar(255),
      payment_intent_id varchar(255),
      charge_id varchar(255),
      status varchar(30) NOT NULL CHECK (status IN
        ('pending', 'succeeded', 'failed', 'expired', 'partially_refunded', 'refunded', 'disputed')),
      amount_cents integer NOT NULL CHECK (amount_cents >= 0),
      amount_refunded_cents integer NOT NULL DEFAULT 0,
      currency char(3) NOT NULL,
      fee_cents integer,
      net_cents integer,
      payment_method_type varchar(60),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX payments_intent_uidx ON payments (provider, payment_intent_id) WHERE payment_intent_id IS NOT NULL;
    CREATE UNIQUE INDEX payments_session_uidx ON payments (provider, checkout_session_id) WHERE checkout_session_id IS NOT NULL;
    CREATE INDEX payments_order_idx ON payments (order_id);

    CREATE TABLE refunds (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      payment_id uuid REFERENCES payments(id) ON DELETE SET NULL,
      provider varchar(20) NOT NULL CHECK (provider IN ('stripe', 'mock')),
      provider_refund_id varchar(255),
      amount_cents integer NOT NULL CHECK (amount_cents > 0),
      currency char(3) NOT NULL,
      status varchar(30) NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed', 'canceled', 'requires_action')),
      reason varchar(60),
      note text,
      initiated_by_admin_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX refunds_provider_refund_uidx ON refunds (provider, provider_refund_id) WHERE provider_refund_id IS NOT NULL;
    CREATE INDEX refunds_order_idx ON refunds (order_id);

    CREATE TABLE fulfillment_orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      provider varchar(20) NOT NULL CHECK (provider IN ('printify', 'mock')),
      shop_id varchar(40),
      -- Stable reference we send as the provider's external_id. Used to reconcile ambiguous submissions.
      external_reference varchar(100) NOT NULL UNIQUE,
      external_order_id varchar(64),
      submission_state varchar(20) NOT NULL DEFAULT 'pending' CHECK (submission_state IN
        ('pending', 'in_flight', 'unknown', 'created', 'failed')),
      status varchar(30) NOT NULL DEFAULT 'not_submitted' CHECK (status IN
        ('not_submitted', 'awaiting_approval', 'submitted', 'in_production', 'partially_shipped',
         'shipped', 'delivered', 'failed', 'cancelled')),
      provider_status varchar(60),
      attention_required boolean NOT NULL DEFAULT false,
      attention_reason text,
      submission_attempts integer NOT NULL DEFAULT 0,
      last_error text,
      total_cost_cents integer,
      total_shipping_cents integer,
      total_tax_cents integer,
      estimated_shipping_cents integer,
      submitted_at timestamptz,
      sent_to_production_at timestamptz,
      approved_by_admin_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
      cancelled_at timestamptz,
      last_synced_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX fulfillment_orders_external_uidx ON fulfillment_orders (provider, external_order_id)
      WHERE external_order_id IS NOT NULL;
    -- At most one active fulfillment order per order: a second manufacturing order requires
    -- the first to be confirmed cancelled or definitively failed.
    CREATE UNIQUE INDEX fulfillment_orders_one_active_per_order_uidx ON fulfillment_orders (order_id)
      WHERE status <> 'cancelled' AND submission_state <> 'failed';

    CREATE TABLE shipments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      fulfillment_order_id uuid REFERENCES fulfillment_orders(id) ON DELETE SET NULL,
      external_key varchar(200) NOT NULL UNIQUE,
      carrier varchar(60),
      tracking_number varchar(120),
      tracking_url text,
      status varchar(20) NOT NULL DEFAULT 'shipped' CHECK (status IN ('shipped', 'delivered')),
      shipped_at timestamptz,
      delivered_at timestamptz,
      customer_notified_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX shipments_order_idx ON shipments (order_id);

    CREATE TABLE shipment_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shipment_id uuid NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
      order_item_id uuid NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
      quantity integer NOT NULL CHECK (quantity > 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (shipment_id, order_item_id)
    );

    CREATE TABLE marketing_attributions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
      session_key varchar(64),
      source varchar(200),
      medium varchar(200),
      campaign varchar(200),
      content varchar(200),
      term varchar(200),
      referrer_host varchar(255),
      landing_path varchar(500),
      landing_product_slug varchar(160),
      landing_collection_slug varchar(160),
      click_id_type varchar(10),
      touched_at timestamptz,
      first_touch jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX marketing_attributions_campaign_idx ON marketing_attributions (source, campaign);
  `);
}

export async function down({ context: sequelize }: MigrationContext) {
  await sequelize.query(`
    DROP TABLE IF EXISTS marketing_attributions;
    DROP TABLE IF EXISTS shipment_items;
    DROP TABLE IF EXISTS shipments;
    DROP TABLE IF EXISTS fulfillment_orders;
    DROP TABLE IF EXISTS refunds;
    DROP TABLE IF EXISTS payments;
    DROP TABLE IF EXISTS order_items;
    DROP TABLE IF EXISTS orders;
    DROP SEQUENCE IF EXISTS order_number_seq;
  `);
}
