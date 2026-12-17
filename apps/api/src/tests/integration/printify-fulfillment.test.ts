import { createHmac } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import type Stripe from 'stripe';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { BackgroundJob, EmailNotification, FulfillmentOrder, Order, Product, ProductVariant } from '../../database/models/index.js';
import { closeSequelize } from '../../database/sequelize.js';
import { PrintifyApiError } from '../../integrations/printify/printify.client.js';
import { setIntegrationsForTesting } from '../../integrations/registry.js';
import { normalizeStripeEvent } from '../../integrations/stripe/stripe.gateway.js';
import { JobError } from '../../jobs/worker.js';
import { SYSTEM_ACTOR } from '../../modules/admin/audit.service.js';
import { setProductStatus } from '../../modules/catalog/admin-catalog.service.js';
import { importPrintifyProduct, syncPrintifyProduct } from '../../modules/catalog/printify-catalog.service.js';
import { approveProduction, cancelFulfillment, releaseHeldOrders, submitOrderForFulfillment, syncFulfillmentOrder } from '../../modules/fulfillment/fulfillment.service.js';
import { processPaymentEvent } from '../../modules/payments/payment-events.service.js';
import { patchSetting } from '../../modules/settings/settings.service.js';
import { FakePrintify } from '../fake-printify.js';
import { checkoutSessionObject, FakeStripeGateway, STRIPE_TEST_ENV, stripeEvent } from '../fake-stripe.js';
import { app, purchasableVariant, resetAll, seedCatalog, startCheckout } from '../helpers.js';

const WEBHOOK_SECRET = 'printify-webhook-secret-for-tests';
let fake: FakePrintify;
let server: Express;

async function setup(mode: 'manual' | 'automatic', extra: Record<string, string> = {}) {
  fake = new FakePrintify(2);
  await resetAll({
    ...STRIPE_TEST_ENV,
    FULFILLMENT_MODE: mode,
    FULFILLMENT_PAUSED: 'false',
    FULFILLMENT_ALLOW_TEST_PAYMENTS: 'true',
    PRINTIFY_API_TOKEN: 'test-token',
    PRINTIFY_SHOP_ID: fake.shopId,
    PRINTIFY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ...extra,
  });
  const client = fake.client();
  const gateway = new FakeStripeGateway();
  setIntegrationsForTesting({ printifyClient: client, printifyCatalog: client, paymentGateway: gateway, stripeGateway: gateway });
  // With a Printify token, the seed creates drafts only; link them to the (fake) Printify products.
  await seedCatalog();
  for (const [i, slug] of ['never-forget-classic-tee', 'never-forget-subtle-tee'].entries()) {
    const draft = await Product.findOne({ where: { slug } });
    expect(draft!.status).toBe('draft');
    await importPrintifyProduct({ printifyProductId: fake.products[i]!.id, targetProductId: draft!.id }, SYSTEM_ACTOR);
    await setProductStatus(draft!.id, 'published', { type: 'admin', id: null });
  }
  server = app();
}

async function paidOrder(lines: Array<{ slug: string; size: string; quantity: number }>): Promise<Order> {
  const items = [];
  for (const l of lines) items.push({ variantId: (await purchasableVariant(l.slug, l.size)).id, quantity: l.quantity });
  const { res } = await startCheckout(request(server), items);
  expect(res.status).toBe(201);
  const order = (await Order.findOne({ where: { orderNumber: res.body.orderNumber } }))!;
  const event = normalizeStripeEvent(JSON.parse(stripeEvent('checkout.session.completed', checkoutSessionObject(order))) as Stripe.Event);
  await processPaymentEvent(event);
  return order.reload();
}

const ORDERS_CREATE = /\/orders\.json$/;

afterAll(async () => {
  await closeSequelize();
});

describe('Printify API client', () => {
  it('paginates product lists and retries throttled reads', async () => {
    const big = new FakePrintify(120);
    big.inject({ kind: 'status', method: 'GET', match: /products\.json$/, status: 429, headers: { 'Retry-After': '1' } });
    const all = await big.client().listAllProducts(big.shopId);
    expect(all).toHaveLength(120);
    expect(big.count('GET', /products\.json/)).toBe(4); // 3 pages + 1 throttled retry
    expect(big.requests[0]!.headers['user-agent']).toBeTruthy();
  });

  it('never retries an order creation automatically', async () => {
    const f = new FakePrintify(1);
    f.inject({ kind: 'status', method: 'POST', match: ORDERS_CREATE, status: 502 });
    await expect(
      f.client().createOrder(f.shopId, { external_id: 'X-1', line_items: [], shipping_method: 1, send_shipping_notification: false, address_to: {} as never }),
    ).rejects.toBeInstanceOf(PrintifyApiError);
    expect(f.count('POST', ORDERS_CREATE)).toBe(1);
  });
});

describe('catalog import and synchronization', () => {
  beforeEach(async () => setup('manual'));

  it('imports enabled variants with owner default prices and Printify costs', async () => {
    const product = await Product.findOne({ where: { slug: 'never-forget-classic-tee' }, include: [{ model: ProductVariant, as: 'variants' }] });
    expect(product!.fulfillmentProvider).toBe('printify');
    const live = product!.variants!.filter((v) => !v.removedAt);
    expect(live.every((v) => v.source === 'printify')).toBe(true);
    expect(live.find((v) => v.size === '3XL')!.priceCents).toBe(3099);
    expect(live.find((v) => v.size === '3XL')!.estimatedCostCents).toBe(1603);
    expect(live.some((v) => v.colorName === 'Moss' && v.size === '4XL')).toBe(false); // disabled in Printify
  });

  it('preserves owner prices and copy while syncing provider fields, new, disabled and removed variants', async () => {
    const product = (await Product.findOne({ where: { slug: 'never-forget-classic-tee' } }))!;
    const target = await purchasableVariant('never-forget-classic-tee', 'M', 'Black');
    await target.update({ priceCents: 2799 });
    await product.update({ name: 'Owner Edited Name' });

    const remote = fake.products[0]!;
    const black = remote.options.find((o) => o.type === 'color')!.values.find((v) => v.title === 'Black')!;
    const sizeM = remote.options.find((o) => o.type === 'size')!.values.find((v) => v.title === 'M')!;
    const sizeS = remote.options.find((o) => o.type === 'size')!.values.find((v) => v.title === 'S')!;
    const blackM = remote.variants.find((v) => v.options.includes(black.id) && v.options.includes(sizeM.id))!;
    blackM.cost = 1299;
    const blackS = remote.variants.find((v) => v.options.includes(black.id) && v.options.includes(sizeS.id))!;
    blackS.is_enabled = false;
    // Remove an enabled (therefore imported) variant from Printify entirely.
    const removed = [...remote.variants].reverse().find((v) => v.is_enabled && v.id !== blackS.id && v.id !== blackM.id)!;
    remote.variants = remote.variants.filter((v) => v.id !== removed.id);
    remote.options.find((o) => o.type === 'color')!.values.push({ id: 777777, title: 'Navy', colors: ['#1F2A44'] });
    remote.variants.push({ id: 888888, sku: 'NAVY-S', cost: 1265, price: 0, title: 'Navy / S', grams: 200, is_enabled: true, is_available: true, options: [777777, sizeS.id] });

    const result = await syncPrintifyProduct(product.id);
    expect(result.status).toBe('ok');
    expect(result.newVariants).toBe(1);
    expect(result.retiredVariants).toBe(1);

    await product.reload();
    expect(product.name).toBe('Owner Edited Name');
    await target.reload();
    expect(target.priceCents).toBe(2799);
    expect(target.estimatedCostCents).toBe(1299);
    const disabled = await ProductVariant.findOne({ where: { productId: product.id, externalVariantId: String(blackS.id) } });
    expect(disabled!.isPurchasable).toBe(false);
    const navy = await ProductVariant.findOne({ where: { productId: product.id, externalVariantId: '888888' } });
    expect(navy!.priceCents).toBe(2599);
    expect(navy!.needsPriceReview).toBe(true);
  });

  it('marks products deleted in Printify as missing and stops sales', async () => {
    const product = (await Product.findOne({ where: { slug: 'never-forget-subtle-tee' } }))!;
    fake.products = fake.products.filter((p) => p.id !== product.printifyProductId);
    const result = await syncPrintifyProduct(product.id);
    expect(result.status).toBe('missing');
    expect(await ProductVariant.count({ where: { productId: product.id, isAvailable: true } })).toBe(0);
    const res = await request(server).post('/api/cart/validate').send({ items: [{ variantId: (await ProductVariant.findOne({ where: { productId: product.id } }))!.id, quantity: 1 }] });
    expect(res.body.lines[0].available).toBe(false);
  });
});

describe('fulfillment safety', () => {
  it('blocks Stripe test-mode orders from real fulfillment unless explicitly allowed', async () => {
    await setup('automatic', { FULFILLMENT_ALLOW_TEST_PAYMENTS: 'false' });
    const order = await paidOrder([{ slug: 'never-forget-classic-tee', size: 'M', quantity: 1 }]);
    expect(await submitOrderForFulfillment(order.id)).toBe('held');
    await order.reload();
    expect(order.fulfillmentHoldReason).toBe('test_payment_blocked');
    expect(fake.count('POST', ORDERS_CREATE)).toBe(0);
  });

  it('holds paid orders while paused and releases them afterwards', async () => {
    await setup('automatic');
    await patchSetting('fulfillment', { paused: true, pausedReason: 'Testing pause' });
    const order = await paidOrder([{ slug: 'never-forget-classic-tee', size: 'M', quantity: 1 }]);
    expect(await submitOrderForFulfillment(order.id)).toBe('held');
    expect(fake.count('POST', ORDERS_CREATE)).toBe(0);
    await expect(releaseHeldOrders(SYSTEM_ACTOR)).rejects.toThrow(/still paused/);
    await patchSetting('fulfillment', { paused: false });
    expect(await releaseHeldOrders(SYSTEM_ACTOR)).toBe(1);
    expect(await BackgroundJob.count({ where: { type: 'fulfillment.submit' } })).toBe(2);
    expect(await submitOrderForFulfillment(order.id)).toBe('sent_to_production');
  });

  it('MANUAL mode creates the Printify order on hold and only starts production on approval', async () => {
    await setup('manual');
    const order = await paidOrder([{ slug: 'never-forget-classic-tee', size: 'L', quantity: 2 }]);
    expect(await submitOrderForFulfillment(order.id)).toBe('awaiting_approval');
    expect(fake.count('POST', /send_to_production/)).toBe(0);
    const [remote] = [...fake.orders.values()];
    expect(remote!.external_id).toBe(order.orderNumber);
    expect(remote!.line_items[0]!.metadata?.external_id).toBeTruthy();
    expect(remote!.status).toBe('on-hold');

    await approveProduction(order.id, { type: 'admin', id: null });
    await expect(approveProduction(order.id, { type: 'admin', id: null })).rejects.toThrow();
    expect(fake.count('POST', /send_to_production/)).toBe(1);
    await order.reload();
    expect(order.fulfillmentStatus).toBe('submitted');
  });

  it('AUTOMATIC mode submits and sends to production in one step', async () => {
    await setup('automatic');
    const order = await paidOrder([{ slug: 'never-forget-subtle-tee', size: 'XL', quantity: 1 }]);
    expect(await submitOrderForFulfillment(order.id)).toBe('sent_to_production');
    expect(fake.count('POST', /send_to_production/)).toBe(1);
    // Running the job again (e.g. a redelivered job) does not create anything new.
    expect(await submitOrderForFulfillment(order.id)).toBe('sent_to_production');
    expect(fake.orders.size).toBe(1);
  });

  it('reconciles an ambiguous timeout instead of creating a duplicate order', async () => {
    await setup('automatic');
    const order = await paidOrder([{ slug: 'never-forget-classic-tee', size: 'M', quantity: 1 }]);
    fake.inject({ kind: 'network-after', method: 'POST', match: ORDERS_CREATE });
    await expect(submitOrderForFulfillment(order.id)).rejects.toBeInstanceOf(JobError);
    const fo = (await FulfillmentOrder.findOne({ where: { orderId: order.id } }))!;
    expect(fo.submissionState).toBe('unknown');
    expect(fake.orders.size).toBe(1); // it WAS created

    expect(await submitOrderForFulfillment(order.id)).toBe('sent_to_production');
    await fo.reload();
    expect(fo.submissionState).toBe('created');
    expect(fo.externalOrderId).toBe([...fake.orders.keys()][0]);
    expect(fake.count('POST', ORDERS_CREATE)).toBe(1);
    expect(fake.orders.size).toBe(1);
  });

  it('waits out the grace period before resubmitting when the order truly does not exist', async () => {
    await setup('automatic');
    const order = await paidOrder([{ slug: 'never-forget-classic-tee', size: 'M', quantity: 1 }]);
    fake.inject({ kind: 'network-before', method: 'POST', match: ORDERS_CREATE });
    await expect(submitOrderForFulfillment(order.id)).rejects.toBeInstanceOf(JobError);
    await expect(submitOrderForFulfillment(order.id)).rejects.toThrow(/waiting before reconciling/);
    expect(fake.count('POST', ORDERS_CREATE)).toBe(1);

    await FulfillmentOrder.update({ submittedAt: new Date(Date.now() - 5 * 60_000) }, { where: { orderId: order.id } });
    expect(await submitOrderForFulfillment(order.id)).toBe('sent_to_production');
    expect(fake.orders.size).toBe(1);
  });

  it('adopts the existing order when Printify reports a duplicate external_id (409)', async () => {
    await setup('manual');
    const order = await paidOrder([{ slug: 'never-forget-classic-tee', size: 'M', quantity: 1 }]);
    const existing = await fake.client().createOrder(fake.shopId, {
      external_id: order.orderNumber, line_items: [], shipping_method: 1, send_shipping_notification: false,
      address_to: { first_name: 'A', last_name: 'B', email: 'a@example.test', country: 'US', region: 'TX', address1: '1', city: 'X', zip: '1' },
    });
    expect(await submitOrderForFulfillment(order.id)).toBe('awaiting_approval');
    const fo = (await FulfillmentOrder.findOne({ where: { orderId: order.id } }))!;
    expect(fo.externalOrderId).toBe(existing.id);
    expect(fake.orders.size).toBe(1);
  });

  it('marks definitive rejections as failed and alerts the owner', async () => {
    await setup('automatic');
    const order = await paidOrder([{ slug: 'never-forget-classic-tee', size: 'M', quantity: 1 }]);
    fake.inject({ kind: 'status', method: 'POST', match: ORDERS_CREATE, status: 400, body: { message: 'Invalid address' } });
    expect(await submitOrderForFulfillment(order.id)).toBe('failed');
    await order.reload();
    expect(order.fulfillmentStatus).toBe('failed');
    expect(order.fulfillmentAttention).toMatch(/Invalid address/);
    expect(await EmailNotification.count({ where: { type: 'internal_alert' } })).toBeGreaterThan(0);
  });
});

describe('shipments, out-of-order updates and cancellation', () => {
  it('records partial then full shipments and ignores stale provider statuses', async () => {
    await setup('automatic');
    const order = await paidOrder([
      { slug: 'never-forget-classic-tee', size: 'M', quantity: 1 },
      { slug: 'never-forget-subtle-tee', size: 'L', quantity: 1 },
    ]);
    await submitOrderForFulfillment(order.id);
    const fo = (await FulfillmentOrder.findOne({ where: { orderId: order.id } }))!;
    const remoteId = fo.externalOrderId!;

    fake.ship(remoteId, [0]);
    await syncFulfillmentOrder(fo.id);
    await order.reload();
    expect(order.fulfillmentStatus).toBe('partially_shipped');
    const partialEmail = await EmailNotification.findOne({ where: { type: 'shipment' } });
    expect(partialEmail!.payload['partial']).toBe(true);

    fake.ship(remoteId, [1], true);
    fake.update(remoteId, (o) => { o.shipments!.forEach((s) => (s.delivered_at = '2026-12-20 10:00:00+00:00')); });
    await syncFulfillmentOrder(fo.id);
    await order.reload();
    expect(order.fulfillmentStatus).toBe('delivered');
    expect(order.actualProductionCostCents).toBeGreaterThan(0);

    // A stale "in-production" read must not move the order backwards.
    fake.update(remoteId, (o) => { o.status = 'in-production'; });
    await syncFulfillmentOrder(fo.id);
    await order.reload();
    expect(order.fulfillmentStatus).toBe('delivered');
    expect(await EmailNotification.count({ where: { type: 'shipment' } })).toBe(2);
  });

  it('cancels at Printify only while on hold', async () => {
    await setup('manual');
    const a = await paidOrder([{ slug: 'never-forget-classic-tee', size: 'M', quantity: 1 }]);
    await submitOrderForFulfillment(a.id);
    const res = await cancelFulfillment(a.id, { type: 'admin', id: null }, { notifyCustomer: true, reason: 'Customer request' });
    expect(res.providerCancelled).toBe(true);
    await a.reload();
    expect(a.fulfillmentStatus).toBe('cancelled');
    expect([...fake.orders.values()][0]!.status).toBe('canceled');

    const b = await paidOrder([{ slug: 'never-forget-classic-tee', size: 'M', quantity: 1 }]);
    await submitOrderForFulfillment(b.id);
    await approveProduction(b.id, { type: 'admin', id: null });
    await expect(cancelFulfillment(b.id, { type: 'admin', id: null }, { notifyCustomer: false, reason: null })).rejects.toThrow(/can no longer be cancelled/);
  });
});

describe('Printify webhooks', () => {
  const sign = (body: string, secret = WEBHOOK_SECRET) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  const send = (body: string, sig?: string) => request(server).post('/api/webhooks/printify').set('Content-Type', 'application/json').set('X-Pfy-Signature', sig ?? sign(body)).send(body);

  it('verifies signatures, de-duplicates events and triggers an authoritative sync', async () => {
    await setup('manual');
    const order = await paidOrder([{ slug: 'never-forget-classic-tee', size: 'M', quantity: 1 }]);
    await submitOrderForFulfillment(order.id);
    const fo = (await FulfillmentOrder.findOne({ where: { orderId: order.id } }))!;
    const body = JSON.stringify({ id: 'evt-1', type: 'order:updated', created_at: '2026-12-17 12:00:00+00:00', resource: { id: fo.externalOrderId, type: 'order', data: { status: 'in-production' } } });

    expect((await send(body, sign(body, 'wrong'))).status).toBe(401);
    expect((await send(body, 'sha256=00')).status).toBe(401);
    const ok = await send(body);
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('processed');
    expect((await send(body)).body.status).toBe('duplicate');
    expect(await BackgroundJob.count({ where: { type: 'fulfillment.sync', payload: { fulfillmentOrderId: fo.id } } })).toBeGreaterThan(0);

    const unknown = JSON.stringify({ id: 'evt-2', type: 'order:updated', created_at: '2026-12-17 12:00:00+00:00', resource: { id: 'not-ours', type: 'order', data: null } });
    expect((await send(unknown)).body.status).toBe('ignored');
  });
});
