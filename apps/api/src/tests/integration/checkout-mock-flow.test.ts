import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeSequelize } from '../../database/sequelize.js';
import { BackgroundJob, EmailNotification, Order, OrderItem, Product, ProductVariant } from '../../database/models/index.js';
import type { MockEmailTransport } from '../../integrations/email/email.transport.js';
import { app, completeMockCheckout, drainJobs, idempotencyKey, loginAdmin, ORIGIN, purchasableVariant, resetAll, seedCatalog, startCheckout } from '../helpers.js';

let email: MockEmailTransport;
beforeEach(async () => {
  ({ email } = await resetAll());
  await seedCatalog();
});
afterAll(async () => {
  await closeSequelize();
});

describe('cart validation', () => {
  it('prices every line on the server and ignores client-supplied prices', async () => {
    const v = await purchasableVariant('never-forget-classic-tee', '2XL');
    const res = await request(app())
      .post('/api/cart/validate')
      .send({ items: [{ variantId: v.id, quantity: 2, unitPriceCents: 1 }] });
    expect(res.status).toBe(200);
    expect(res.body.lines[0].unitPriceCents).toBe(2899);
    expect(res.body.subtotalCents).toBe(5798);
    expect(res.body.shipping.amountCents).toBe(495 + 200);
  });

  it('rejects malformed ids, zero/oversized quantities and too many lines', async () => {
    const v = await purchasableVariant('never-forget-classic-tee');
    const server = app();
    expect((await request(server).post('/api/cart/validate').send({ items: [{ variantId: 'not-a-uuid', quantity: 1 }] })).status).toBe(400);
    expect((await request(server).post('/api/cart/validate').send({ items: [{ variantId: v.id, quantity: 0 }] })).status).toBe(400);
    expect((await request(server).post('/api/cart/validate').send({ items: [{ variantId: v.id, quantity: 11 }] })).status).toBe(400);
    expect((await request(server).post('/api/cart/validate').send({ items: [] })).status).toBe(400);
  });

  it('flags unknown, unpublished and unavailable variants', async () => {
    const v = await purchasableVariant('never-forget-subtle-tee');
    const unavailable = await purchasableVariant('never-forget-classic-tee', 'L');
    await unavailable.update({ isAvailable: false });
    await Product.update({ status: 'draft' }, { where: { slug: 'never-forget-subtle-tee' } });
    const res = await request(app())
      .post('/api/cart/validate')
      .send({ items: [{ variantId: '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', quantity: 1 }, { variantId: v.id, quantity: 1 }, { variantId: unavailable.id, quantity: 1 }] });
    expect(res.status).toBe(200);
    expect(res.body.lines.map((l: { available: boolean }) => l.available)).toEqual([false, false, false]);
    expect(res.body.subtotalCents).toBe(0);
  });
});

describe('checkout (mock payments)', () => {
  it('creates a pending order with immutable item snapshots and server-side totals', async () => {
    const v = await purchasableVariant('never-forget-classic-tee', 'M', 'Black');
    const { res } = await startCheckout(request(app()), [{ variantId: v.id, quantity: 3 }]);
    expect(res.status).toBe(201);
    expect(res.body.orderNumber).toMatch(/^MOCK-\d{6}$/);
    const order = await Order.findOne({ where: { orderNumber: res.body.orderNumber }, include: [{ model: OrderItem, as: 'items' }] });
    expect(order!.paymentStatus).toBe('pending');
    expect(order!.subtotalCents).toBe(3 * 2599);
    expect(order!.shippingCents).toBe(495 + 2 * 200);
    expect(order!.totalCents).toBe(order!.subtotalCents + order!.shippingCents);
    const item = order!.items![0]!;
    expect(item.productName).toBe('Never Forget. — The Classic Tee');
    expect(item.colorName).toBe('Black');
    expect(item.estimatedUnitCostCents).toBe(1265);

    // Later catalog edits never change the order snapshot.
    await ProductVariant.update({ priceCents: 9999 }, { where: { id: v.id } });
    await item.reload();
    expect(item.unitPriceCents).toBe(2599);
  });

  it('is idempotent per request key and refuses key reuse for a different cart', async () => {
    const v = await purchasableVariant('never-forget-classic-tee');
    const server = app();
    const key = idempotencyKey();
    const first = await startCheckout(request(server), [{ variantId: v.id, quantity: 1 }], key);
    const again = await startCheckout(request(server), [{ variantId: v.id, quantity: 1 }], key);
    expect(again.res.status).toBe(201);
    expect(again.res.body.orderNumber).toBe(first.res.body.orderNumber);
    expect(await Order.count()).toBe(1);
    const different = await startCheckout(request(server), [{ variantId: v.id, quantity: 2 }], key);
    expect(different.res.status).toBe(409);
    expect(different.res.body.error.code).toBe('idempotency_key_reused');
  });

  it('refuses checkout for an unavailable item', async () => {
    const v = await purchasableVariant('never-forget-classic-tee');
    await v.update({ isEnabled: false });
    const { res } = await startCheckout(request(app()), [{ variantId: v.id, quantity: 1 }]);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('cart_invalid');
    expect(await Order.count()).toBe(0);
  });

  it('does not fulfill failed or expired payments', async () => {
    const v = await purchasableVariant('never-forget-classic-tee');
    const server = app();
    const a = await startCheckout(request(server), [{ variantId: v.id, quantity: 1 }]);
    const b = await startCheckout(request(server), [{ variantId: v.id, quantity: 1 }]);
    expect((await request(server).post(`/api/dev/mock-checkout/${a.sessionId}/fail`)).status).toBe(200);
    expect((await request(server).post(`/api/dev/mock-checkout/${b.sessionId}/expire`)).status).toBe(200);
    await drainJobs();
    const orders = await Order.findAll({ order: [['createdAt', 'ASC']] });
    expect(orders.map((o) => o.paymentStatus)).toEqual(['failed', 'expired']);
    expect(await BackgroundJob.count({ where: { type: 'fulfillment.submit' } })).toBe(0);
    // A tracking link is never issued for unpaid orders.
    expect((await request(server).get(`/api/checkout/status?session_id=${a.sessionId}`)).body.trackingUrl).toBeNull();
  });
});

describe('end-to-end mock purchase', () => {
  it('runs payment → confirmation → approval → partial and full shipment → delivery → tracking', async () => {
    const server = app();
    const classic = await purchasableVariant('never-forget-classic-tee', 'M', 'White');
    const subtle = await purchasableVariant('never-forget-subtle-tee', 'XL', 'Black');
    const { res, sessionId } = await startCheckout(request(server), [{ variantId: classic.id, quantity: 1 }, { variantId: subtle.id, quantity: 2 }]);
    expect(res.status).toBe(201);

    const paid = await completeMockCheckout(server, sessionId!);
    expect(paid.status).toBe(200);
    // Duplicate completion (e.g. a double click or replayed event) changes nothing.
    expect((await completeMockCheckout(server, sessionId!)).status).toBe(409);
    await drainJobs();

    const status = await request(server).get(`/api/checkout/status?session_id=${sessionId}`);
    expect(status.body.paymentStatus).toBe('paid');
    expect(status.body.maskedEmail).toMatch(/^b\*+@example\.test$/);
    expect(status.body.purchaseEvent.eventId).toBe(res.body.orderNumber);
    expect(status.body.trackingUrl).toMatch(/\/track\/[A-Za-z0-9_-]{43}$/);
    expect(email.sent.filter((m) => m.subject.includes('Order confirmed'))).toHaveLength(1);

    // Mock mode requires approval by default (mirrors MANUAL mode).
    const order = await Order.findOne({ where: { orderNumber: res.body.orderNumber } });
    expect(order!.fulfillmentStatus).toBe('awaiting_approval');

    const { agent, csrf } = await loginAdmin(server);
    const post = (path: string, body: object) => agent.post(path).set('Origin', ORIGIN).set('X-CSRF-Token', csrf).send(body);
    expect((await post(`/api/admin/orders/${order!.id}/approve-production`, { confirm: true })).status).toBe(200);

    expect((await post(`/api/dev/fulfillment/${order!.id}/simulate`, { action: 'ship_partial' })).status).toBe(200);
    await order!.reload();
    expect(order!.fulfillmentStatus).toBe('partially_shipped');
    expect((await post(`/api/dev/fulfillment/${order!.id}/simulate`, { action: 'ship_all' })).status).toBe(200);
    expect((await post(`/api/dev/fulfillment/${order!.id}/simulate`, { action: 'deliver' })).status).toBe(200);
    await drainJobs();
    await order!.reload();
    expect(order!.fulfillmentStatus).toBe('delivered');
    expect(order!.actualProductionCostCents).not.toBeNull();

    const token = status.body.trackingUrl.split('/').pop();
    const tracking = await request(server).get(`/api/tracking/${token}`);
    expect(tracking.status).toBe(200);
    expect(tracking.body.fulfillmentStatus).toBe('delivered');
    expect(tracking.body.shipments.length).toBe(2);
    expect(email.sent.filter((m) => m.subject.toLowerCase().includes('shipped'))).toHaveLength(2);
    expect(await EmailNotification.count({ where: { type: 'shipment', status: 'sent' } })).toBe(2);
  });
});

describe('admin dashboard date grouping', () => {
  it('groups the daily trend in the requested time zone and rejects unknown zones', async () => {
    const server = app();
    const v = await purchasableVariant('never-forget-classic-tee', 'M', 'Black');
    const { res, sessionId } = await startCheckout(request(server), [{ variantId: v.id, quantity: 1 }]);
    expect((await completeMockCheckout(server, sessionId!)).status).toBe(200);
    // 10:30 PM on Dec 17 in New York is already Dec 18 in UTC.
    await Order.update({ paidAt: new Date('2026-12-18T03:30:00Z') }, { where: { orderNumber: res.body.orderNumber } });

    const { agent } = await loginAdmin(server);
    const range = 'from=2026-12-17T05:00:00.000Z&to=2026-12-19T05:00:00.000Z&mode=all';
    const local = await agent.get(`/api/admin/dashboard?${range}&tz=America/New_York`);
    expect(local.status).toBe(200);
    expect(local.body.trend).toEqual([expect.objectContaining({ day: '2026-12-17', orders: 1 })]);

    const utc = await agent.get(`/api/admin/dashboard?${range}`);
    expect(utc.body.trend).toEqual([expect.objectContaining({ day: '2026-12-18', orders: 1 })]);

    expect((await agent.get(`/api/admin/dashboard?${range}&tz=Not/A_Zone`)).status).toBe(400);
    expect((await agent.get(`/api/admin/dashboard?${range}&tz=${encodeURIComponent("UTC'; --")}`)).status).toBe(400);
  });
});

describe('admin policies', () => {
  it('saves one policy page at a time and leaves the others alone', async () => {
    const server = app();
    const { agent, csrf } = await loginAdmin(server);
    const save = (value: unknown) => agent.patch('/api/admin/settings/policies').set('Origin', ORIGIN).set('X-CSRF-Token', csrf).send(value as object);

    expect((await save({ returns: { title: 'Returns', body: 'Thirty days.', approved: true } })).status).toBe(200);
    const returns = await request(server).get('/api/pages/returns');
    expect(returns.body).toMatchObject({ title: 'Returns', body: 'Thirty days.', approved: true });
    expect((await request(server).get('/api/pages/shipping')).body).toMatchObject({ title: 'Shipping Policy', approved: false });

    expect((await save({ notAPage: { title: 'x', body: 'y', approved: true } })).status).toBe(400);
  });
});
