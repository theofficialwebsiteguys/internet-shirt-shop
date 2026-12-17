import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../app.js';
import { setConfigForTesting } from '../config/env.js';
import { Product, ProductVariant } from '../database/models/index.js';
import { getSequelize } from '../database/sequelize.js';
import { seedInitialData } from '../database/seed-data.js';
import { MockEmailTransport } from '../integrations/email/email.transport.js';
import { resetIntegrations, setIntegrationsForTesting } from '../integrations/registry.js';
import { buildJobHandlers } from '../jobs/handlers.js';
import { JobWorker } from '../jobs/worker.js';
import { resetRateLimits } from '../middleware/common.js';
import { createAdminUser } from '../modules/auth/auth.service.js';
import { setFulfillmentProviderForTesting } from '../modules/fulfillment/fulfillment.service.js';
import { clearSettingsCache } from '../modules/settings/settings.service.js';

export type Agent = ReturnType<typeof request.agent>;

export const ORIGIN = 'http://localhost:4200';
export const ADMIN_EMAIL = 'admin@example.test';
export const ADMIN_PASSWORD = 'correct-horse-battery-staple-42';

export const TEST_ADDRESS = {
  line1: '123 Example St',
  line2: null,
  city: 'Springfield',
  state: 'IL',
  postalCode: '62701',
  country: 'US',
};

/** Empties every table (keeps the schema) and restores default configuration/integrations. */
export async function resetAll(env: Partial<NodeJS.ProcessEnv> = {}): Promise<{ email: MockEmailTransport }> {
  setConfigForTesting(env);
  resetIntegrations();
  setFulfillmentProviderForTesting(null);
  clearSettingsCache();
  resetRateLimits();
  const sequelize = getSequelize();
  const [tables] = await sequelize.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`);
  const names = (tables as Array<{ tablename: string }>).map((t) => `"${t.tablename}"`).join(', ');
  await sequelize.query(`TRUNCATE ${names} RESTART IDENTITY CASCADE; ALTER SEQUENCE order_number_seq RESTART WITH 100001;`);
  const email = new MockEmailTransport();
  setIntegrationsForTesting({ emailTransport: email });
  return { email };
}

export async function seedCatalog(): Promise<void> {
  await seedInitialData();
}

export function app(): Express {
  return createApp({ worker: testWorker() });
}

let worker: JobWorker | null = null;
export function testWorker(): JobWorker {
  return (worker ??= new JobWorker(buildJobHandlers(), 50));
}

/** Runs all due jobs synchronously. */
export async function drainJobs(max = 200): Promise<number> {
  return testWorker().drain(max);
}

export async function purchasableVariant(slug: string, size = 'M', color?: string): Promise<ProductVariant> {
  const product = await Product.findOne({ where: { slug }, include: [{ model: ProductVariant, as: 'variants' }] });
  const v = (product?.variants ?? []).find((x) => x.isPurchasable && x.size === size && (!color || x.colorName === color));
  if (!v) throw new Error(`No purchasable ${slug} ${size} variant`);
  return v;
}

export function idempotencyKey(): string {
  return `test_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export async function startCheckout(agent: ReturnType<typeof request> | Agent, items: Array<{ variantId: string; quantity: number }>, key = idempotencyKey()) {
  const res = await agent.post('/api/checkout').send({ items, idempotencyKey: key });
  return { res, key, sessionId: res.body.checkoutUrl ? new URL(res.body.checkoutUrl).searchParams.get('session_id') : null };
}

export async function completeMockCheckout(server: Express, sessionId: string, email = 'buyer@example.test') {
  return request(server)
    .post(`/api/dev/mock-checkout/${sessionId}/complete`)
    .send({ email, name: 'Test Buyer', phone: null, address: TEST_ADDRESS });
}

export async function loginAdmin(server: Express): Promise<{ agent: Agent; csrf: string }> {
  await createAdminUser(ADMIN_EMAIL, 'Test Admin', ADMIN_PASSWORD);
  const agent = request.agent(server);
  const res = await agent.post('/api/admin/auth/login').set('Origin', ORIGIN).send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  if (res.status !== 200) throw new Error(`Login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, csrf: res.body.csrfToken as string };
}
