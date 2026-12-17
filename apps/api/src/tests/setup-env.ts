/**
 * Test environment. Tests never read .env and never touch the development database:
 * they use TEST_DATABASE_URL (default: the iss_test database from docker-compose).
 * No real Stripe, Printify or email credentials are ever used.
 */
const defaults: Record<string, string> = {
  NODE_ENV: 'test',
  TEST_DATABASE_URL: 'postgres://iss:iss_local_dev_only@localhost:5433/iss_test',
  APP_URL: 'http://localhost:4200',
  API_URL: 'http://localhost:3000',
  PAYMENTS_MODE: 'mock',
  FULFILLMENT_MODE: 'mock',
  FULFILLMENT_PAUSED: 'false',
  EMAIL_PROVIDER: 'mock',
  JOB_PROCESSING_ENABLED: 'false',
  CHECKOUT_ALLOWED_COUNTRIES: 'US',
  SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789',
  TRACKING_TOKEN_SECRET: 'test-tracking-secret-0123456789abcdef012345678',
};
process.env['NODE_ENV'] = 'test';
for (const [k, v] of Object.entries(defaults)) {
  if (k === 'NODE_ENV') continue;
  process.env[k] = process.env[k] && k === 'TEST_DATABASE_URL' ? process.env[k] : v;
}
for (const k of ['DATABASE_URL', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'PRINTIFY_API_TOKEN', 'PRINTIFY_SHOP_ID', 'PRINTIFY_WEBHOOK_SECRET', 'RESEND_API_KEY', 'SMTP_HOST', 'OWNER_ALERT_EMAIL']) {
  delete process.env[k];
}
