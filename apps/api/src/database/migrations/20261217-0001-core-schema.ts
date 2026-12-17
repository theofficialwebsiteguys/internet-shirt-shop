import type { MigrationContext } from '../migrator.js';

/**
 * Initial schema: administration, catalog, customers, shipping rules and settings.
 * Money columns are integer cents. Timestamps are timestamptz (UTC).
 */
export async function up({ context: sequelize }: MigrationContext) {
  await sequelize.query(`
    CREATE TABLE admin_users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email varchar(320) NOT NULL UNIQUE CHECK (email = lower(email)),
      name varchar(200) NOT NULL,
      password_hash text NOT NULL,
      role varchar(20) NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin')),
      is_active boolean NOT NULL DEFAULT true,
      failed_login_count integer NOT NULL DEFAULT 0,
      locked_until timestamptz,
      last_login_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE admin_sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      admin_user_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
      token_hash char(64) NOT NULL UNIQUE,
      csrf_token varchar(64) NOT NULL,
      ip_address varchar(64),
      user_agent varchar(500),
      expires_at timestamptz NOT NULL,
      absolute_expires_at timestamptz NOT NULL,
      last_seen_at timestamptz NOT NULL DEFAULT now(),
      revoked_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX admin_sessions_admin_user_id_idx ON admin_sessions (admin_user_id);

    CREATE TABLE customers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      mode varchar(10) NOT NULL CHECK (mode IN ('mock', 'test', 'live')),
      email varchar(320) NOT NULL CHECK (email = lower(email)),
      full_name varchar(200),
      phone varchar(40),
      notes text,
      accepts_marketing boolean NOT NULL DEFAULT false,
      first_order_at timestamptz,
      last_order_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (mode, email)
    );

    CREATE TABLE collections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name varchar(200) NOT NULL,
      slug varchar(160) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
      description text,
      artwork_url text,
      featured_image_url text,
      display_order integer NOT NULL DEFAULT 0,
      is_published boolean NOT NULL DEFAULT false,
      is_featured boolean NOT NULL DEFAULT false,
      seo_title varchar(200),
      seo_description varchar(400),
      marketing_links jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE products (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      collection_id uuid REFERENCES collections(id) ON DELETE SET NULL,
      name varchar(200) NOT NULL,
      short_name varchar(120),
      slug varchar(160) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
      short_description text,
      description text,
      manufacturer varchar(120),
      garment_model varchar(120),
      garment_type varchar(120),
      material varchar(300),
      fit varchar(200),
      fabric_weight varchar(120),
      care_instructions jsonb NOT NULL DEFAULT '[]'::jsonb,
      features jsonb NOT NULL DEFAULT '[]'::jsonb,
      status varchar(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
      is_featured boolean NOT NULL DEFAULT false,
      display_order integer NOT NULL DEFAULT 0,
      collection_display_order integer NOT NULL DEFAULT 0,
      seo_title varchar(200),
      seo_description varchar(400),
      currency char(3) NOT NULL DEFAULT 'USD',
      fulfillment_provider varchar(20) NOT NULL DEFAULT 'mock' CHECK (fulfillment_provider IN ('printify', 'mock')),
      printify_shop_id varchar(40),
      printify_product_id varchar(64),
      print_provider_id integer,
      blueprint_id integer,
      external_title varchar(500),
      external_updated_at timestamptz,
      last_synced_at timestamptz,
      sync_status varchar(20) NOT NULL DEFAULT 'never' CHECK (sync_status IN ('never', 'ok', 'error', 'missing')),
      sync_error text,
      published_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT products_printify_mapping_complete CHECK (
        fulfillment_provider <> 'printify' OR (printify_shop_id IS NOT NULL AND printify_product_id IS NOT NULL)
      )
    );
    CREATE UNIQUE INDEX products_printify_product_uidx ON products (printify_shop_id, printify_product_id)
      WHERE printify_product_id IS NOT NULL;
    CREATE INDEX products_collection_idx ON products (collection_id);
    CREATE INDEX products_status_idx ON products (status);

    CREATE TABLE product_variants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      source varchar(20) NOT NULL DEFAULT 'mock' CHECK (source IN ('printify', 'mock')),
      color_name varchar(100) NOT NULL,
      color_hex varchar(7),
      size varchar(20) NOT NULL,
      size_rank integer NOT NULL DEFAULT 0,
      sku varchar(120),
      price_cents integer NOT NULL CHECK (price_cents >= 0),
      currency char(3) NOT NULL DEFAULT 'USD',
      estimated_cost_cents integer CHECK (estimated_cost_cents >= 0),
      printify_shop_id varchar(40),
      external_product_id varchar(64),
      external_variant_id varchar(64),
      print_provider_id integer,
      is_enabled boolean NOT NULL DEFAULT true,
      is_available boolean NOT NULL DEFAULT true,
      is_active boolean NOT NULL DEFAULT true,
      needs_price_review boolean NOT NULL DEFAULT false,
      weight_grams integer,
      removed_at timestamptz,
      last_synced_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT product_variants_printify_mapping_complete CHECK (
        source <> 'printify' OR (printify_shop_id IS NOT NULL AND external_product_id IS NOT NULL AND external_variant_id IS NOT NULL)
      )
    );
    CREATE INDEX product_variants_product_idx ON product_variants (product_id);
    -- Stable composite mapping to the fulfillment provider (never matched by display name).
    CREATE UNIQUE INDEX product_variants_external_uidx
      ON product_variants (product_id, printify_shop_id, external_product_id, external_variant_id)
      WHERE external_variant_id IS NOT NULL;
    CREATE UNIQUE INDEX product_variants_color_size_live_uidx
      ON product_variants (product_id, color_name, size)
      WHERE removed_at IS NULL;

    CREATE TABLE product_images (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      source varchar(20) NOT NULL DEFAULT 'local' CHECK (source IN ('printify', 'local', 'mock')),
      src text NOT NULL,
      alt varchar(300),
      view varchar(10) NOT NULL DEFAULT 'front' CHECK (view IN ('front', 'back', 'other')),
      color_name varchar(100),
      external_variant_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
      external_key varchar(128),
      is_default boolean NOT NULL DEFAULT false,
      is_hidden boolean NOT NULL DEFAULT false,
      display_order integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX product_images_product_idx ON product_images (product_id);
    CREATE UNIQUE INDEX product_images_external_uidx ON product_images (product_id, external_key)
      WHERE external_key IS NOT NULL;

    CREATE TABLE shipping_rules (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name varchar(120) NOT NULL,
      country_code char(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
      currency char(3) NOT NULL DEFAULT 'USD',
      first_item_cents integer NOT NULL CHECK (first_item_cents >= 0),
      additional_item_cents integer NOT NULL CHECK (additional_item_cents >= 0),
      group_by varchar(20) NOT NULL DEFAULT 'provider' CHECK (group_by IN ('provider', 'order')),
      free_shipping_enabled boolean NOT NULL DEFAULT false,
      free_shipping_threshold_cents integer CHECK (free_shipping_threshold_cents >= 0),
      estimated_provider_first_item_cents integer CHECK (estimated_provider_first_item_cents >= 0),
      estimated_provider_additional_item_cents integer CHECK (estimated_provider_additional_item_cents >= 0),
      estimated_days_min integer,
      estimated_days_max integer,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT shipping_rules_free_threshold_required CHECK (
        free_shipping_enabled = false OR free_shipping_threshold_cents IS NOT NULL
      )
    );
    CREATE UNIQUE INDEX shipping_rules_active_country_uidx ON shipping_rules (country_code) WHERE is_active;

    CREATE TABLE store_settings (
      key varchar(100) PRIMARY KEY,
      value jsonb NOT NULL,
      updated_by_admin_id uuid REFERENCES admin_users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
}

export async function down({ context: sequelize }: MigrationContext) {
  await sequelize.query(`
    DROP TABLE IF EXISTS store_settings;
    DROP TABLE IF EXISTS shipping_rules;
    DROP TABLE IF EXISTS product_images;
    DROP TABLE IF EXISTS product_variants;
    DROP TABLE IF EXISTS products;
    DROP TABLE IF EXISTS collections;
    DROP TABLE IF EXISTS customers;
    DROP TABLE IF EXISTS admin_sessions;
    DROP TABLE IF EXISTS admin_users;
  `);
}
