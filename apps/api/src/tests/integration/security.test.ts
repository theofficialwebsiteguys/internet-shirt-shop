import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import { setConfigForTesting } from '../../config/env.js';
import { AdminSession, AdminUser, EmailNotification, Order } from '../../database/models/index.js';
import { closeSequelize } from '../../database/sequelize.js';
import { deriveTrackingToken } from '../../modules/orders/tracking-token.js';
import { createAdminUser } from '../../modules/auth/auth.service.js';
import { ADMIN_EMAIL, ADMIN_PASSWORD, app, completeMockCheckout, drainJobs, loginAdmin, ORIGIN, purchasableVariant, resetAll, seedCatalog, startCheckout } from '../helpers.js';

beforeEach(async () => {
  await resetAll();
  await seedCatalog();
});
afterAll(async () => {
  await closeSequelize();
});

describe('admin authentication and authorization', () => {
  it('requires a session for every private endpoint', async () => {
    const server = app();
    for (const path of ['/api/admin/dashboard', '/api/admin/orders', '/api/admin/customers', '/api/admin/settings', '/api/admin/integrations', '/api/admin/products', '/api/admin/printify/products', '/api/admin/audit']) {
      const res = await request(server).get(path);
      expect(res.status, path).toBe(401);
    }
    expect((await request(server).post('/api/dev/jobs/drain')).status).toBe(401);
  });

  it('issues an HttpOnly, SameSite session cookie scoped to the API, and never returns the password hash', async () => {
    await createAdminUser(ADMIN_EMAIL, 'Admin', ADMIN_PASSWORD);
    const res = await request(app()).post('/api/admin/auth/login').set('Origin', ORIGIN).send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    expect(res.status).toBe(200);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/iss_admin_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\/api/);
    expect(JSON.stringify(res.body)).not.toMatch(/scrypt|passwordHash/);
    const session = await AdminSession.findOne();
    expect(session!.tokenHash).not.toContain(cookie.split('=')[1]!.split(';')[0]!);
  });

  it('enforces CSRF tokens and allowed origins on state-changing requests', async () => {
    const server = app();
    const { agent, csrf } = await loginAdmin(server);
    const body = { paused: true, reason: 'test' };
    expect((await agent.post('/api/admin/fulfillment/pause').set('Origin', ORIGIN).send(body)).status).toBe(403);
    expect((await agent.post('/api/admin/fulfillment/pause').set('Origin', ORIGIN).set('X-CSRF-Token', 'wrong').send(body)).status).toBe(403);
    expect((await agent.post('/api/admin/fulfillment/pause').set('Origin', 'https://evil.example').set('X-CSRF-Token', csrf).send(body)).status).toBe(403);
    expect((await agent.post('/api/admin/fulfillment/pause').set('Origin', ORIGIN).set('X-CSRF-Token', csrf).send(body)).status).toBe(200);
    expect((await request(server).post('/api/admin/auth/login').set('Origin', 'https://evil.example').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })).status).toBe(403);
  });

  it('locks the account after repeated failures without revealing whether the email exists', async () => {
    const server = app();
    await createAdminUser(ADMIN_EMAIL, 'Admin', ADMIN_PASSWORD);
    const unknown = await request(server).post('/api/admin/auth/login').send({ email: 'nobody@example.test', password: 'wrong-password-1' });
    const wrong = await request(server).post('/api/admin/auth/login').send({ email: ADMIN_EMAIL, password: 'wrong-password-1' });
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
    for (let i = 0; i < 7; i++) await request(server).post('/api/admin/auth/login').send({ email: ADMIN_EMAIL, password: `wrong-password-${i}` });
    const locked = await request(server).post('/api/admin/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    expect(locked.status).toBe(429);
    expect((await AdminUser.findOne())!.lockedUntil).not.toBeNull();
  });

  it('signs out and revokes the session server-side', async () => {
    const server = app();
    const { agent, csrf } = await loginAdmin(server);
    expect((await agent.get('/api/admin/auth/me')).status).toBe(200);
    expect((await agent.post('/api/admin/auth/logout').set('Origin', ORIGIN).set('X-CSRF-Token', csrf)).status).toBe(200);
    expect((await agent.get('/api/admin/auth/me')).status).toBe(401);
  });
});

describe('customer data protection', () => {
  async function paidOrder(server: ReturnType<typeof app>) {
    const v = await purchasableVariant('never-forget-classic-tee');
    const { sessionId } = await startCheckout(request(server), [{ variantId: v.id, quantity: 1 }]);
    await completeMockCheckout(server, sessionId!, 'private.buyer@example.test');
    const status = await request(server).get(`/api/checkout/status?session_id=${sessionId}`);
    return { token: String(status.body.trackingUrl).split('/').pop()!, sessionId: sessionId! };
  }

  it('tracking pages expose no costs, full address, email or payment identifiers', async () => {
    const server = app();
    const { token } = await paidOrder(server);
    const res = await request(server).get(`/api/tracking/${token}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toMatch(/noindex/);
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/private\.buyer|123 Example St|62701|Cost|paymentIntent|mock_pi_|mock_cs_|internalNotes/i);
  });

  it('never makes unpaid orders trackable and rejects guessed tokens', async () => {
    const server = app();
    const v = await purchasableVariant('never-forget-classic-tee');
    await startCheckout(request(server), [{ variantId: v.id, quantity: 1 }]);
    const order = (await Order.findOne())!;
    const token = deriveTrackingToken(order.id, order.trackingTokenVersion);
    expect((await request(server).get(`/api/tracking/${token}`)).status).toBe(404);
    expect((await request(server).get(`/api/tracking/${'A'.repeat(43)}`)).status).toBe(404);
  });

  it('answers tracking-link requests identically whether or not the order exists, and rate limits them', async () => {
    const server = app();
    await paidOrder(server);
    const order = (await Order.findOne({ where: { paymentStatus: 'paid' } }))!;
    const real = await request(server).post('/api/tracking/request-link').send({ email: 'private.buyer@example.test', orderNumber: order.orderNumber });
    const fake = await request(server).post('/api/tracking/request-link').send({ email: 'someone@example.test', orderNumber: 'MOCK-999999' });
    expect(real.status).toBe(202);
    expect(fake.body).toEqual(real.body);
    await drainJobs();
    expect(await EmailNotification.count({ where: { type: 'tracking_link' } })).toBe(1);
    for (let i = 0; i < 3; i++) await request(server).post('/api/tracking/request-link').send({ email: 'x@example.test', orderNumber: 'MOCK-1' });
    expect((await request(server).post('/api/tracking/request-link').send({ email: 'x@example.test', orderNumber: 'MOCK-1' })).status).toBe(429);
  });

  it('only allows the configured storefront origin via CORS', async () => {
    const server = app();
    const ok = await request(server).get('/api/settings').set('Origin', ORIGIN);
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN);
    const bad = await request(server).get('/api/settings').set('Origin', 'https://evil.example');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('credential and production protections', () => {
  it('never exposes server credentials through public settings', async () => {
    await resetAll({ PRINTIFY_API_TOKEN: 'eyJsecret-printify-token', PRINTIFY_SHOP_ID: '1', PRINTIFY_WEBHOOK_SECRET: 'pfy-secret-value', OWNER_ALERT_EMAIL: 'owner@example.test' });
    const res = await request(createApp({ worker: null })).get('/api/settings');
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/eyJsecret|pfy-secret-value|owner@example\.test|sk_|whsec_/);
  });

  it('does not mount simulation routes when the configuration is production', async () => {
    setConfigForTesting({
      NODE_ENV: 'production', DATABASE_URL: process.env['TEST_DATABASE_URL'], APP_URL: 'https://shop.example.com', API_URL: 'https://api.example.com',
      SESSION_SECRET: 'p'.repeat(40), TRACKING_TOKEN_SECRET: 'q'.repeat(40), PAYMENTS_MODE: 'stripe', STRIPE_SECRET_KEY: 'sk_test_only_not_real_0000', STRIPE_WEBHOOK_SECRET: 'whsec_test_only',
      FULFILLMENT_MODE: 'manual', PRINTIFY_API_TOKEN: 'x', PRINTIFY_SHOP_ID: '1', PRINTIFY_WEBHOOK_SECRET: 'y', EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_x', EMAIL_FROM: 'Shop <o@example.com>',
    });
    const server = createApp({ worker: null });
    expect((await request(server).get('/api/dev/mock-checkout/mock_cs_aaaaaaaaaaaaaa')).status).toBe(404);
    expect((await request(server).post('/api/dev/jobs/drain')).status).toBe(404);
    const health = await request(server).get('/api/health');
    expect(health.headers['strict-transport-security']).toBeTruthy();
  });
});
