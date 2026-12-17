import request from 'supertest';
import type { Express } from 'express';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { BackgroundJob, Order, Payment, WebhookEvent } from '../../database/models/index.js';
import { closeSequelize } from '../../database/sequelize.js';
import { setIntegrationsForTesting } from '../../integrations/registry.js';
import { app, loginAdmin, ORIGIN, purchasableVariant, resetAll, seedCatalog, startCheckout } from '../helpers.js';
import { chargeObject, checkoutSessionObject, FakeStripeGateway, signStripePayload, STRIPE_TEST_ENV, stripeEvent } from '../fake-stripe.js';

let server: Express;
let gateway: FakeStripeGateway;

async function pendingOrder(quantity = 1): Promise<Order> {
  const v = await purchasableVariant('never-forget-classic-tee');
  const { res } = await startCheckout(request(server), [{ variantId: v.id, quantity }]);
  expect(res.status).toBe(201);
  expect(res.body.orderNumber).toMatch(/^TEST-/); // Stripe test keys produce TEST- orders
  return (await Order.findOne({ where: { orderNumber: res.body.orderNumber } }))!;
}

function deliver(payload: string, signature = signStripePayload(payload)) {
  return request(server).post('/api/webhooks/stripe').set('Content-Type', 'application/json').set('Stripe-Signature', signature).send(payload);
}

beforeEach(async () => {
  await resetAll(STRIPE_TEST_ENV);
  gateway = new FakeStripeGateway();
  setIntegrationsForTesting({ paymentGateway: gateway, stripeGateway: gateway });
  await seedCatalog();
  // Seeded catalog is mock data; Stripe *test* mode may sell it (live mode may not).
  server = app();
});
afterAll(async () => {
  await closeSequelize();
});

describe('Stripe webhook verification', () => {
  it('rejects missing, invalid and wrongly-signed payloads without side effects', async () => {
    const order = await pendingOrder();
    const payload = stripeEvent('checkout.session.completed', checkoutSessionObject(order));
    expect((await request(server).post('/api/webhooks/stripe').set('Content-Type', 'application/json').send(payload)).status).toBe(400);
    expect((await deliver(payload, 't=1,v1=deadbeef')).status).toBe(400);
    expect((await deliver(payload, signStripePayload(payload, 'whsec_wrong_secret_value'))).status).toBe(400);
    // Signature over different bytes (e.g. re-serialized JSON) must fail.
    expect((await deliver(payload.replace('"paid"', '"paid" '), signStripePayload(payload))).status).toBe(400);
    await order.reload();
    expect(order.paymentStatus).toBe('pending');
    expect(await WebhookEvent.count()).toBe(0);
  });

  it('marks the order paid once, even when the event is delivered twice', async () => {
    const order = await pendingOrder(2);
    const payload = stripeEvent('checkout.session.completed', checkoutSessionObject(order));
    const first = await deliver(payload);
    expect(first.status).toBe(200);
    expect(first.body.result).toBe('processed');
    const second = await deliver(payload);
    expect(second.body.result).toBe('duplicate');
    await order.reload();
    expect(order.paymentStatus).toBe('paid');
    expect(order.mode).toBe('test');
    expect(order.shippingAddress?.city).toBe('Austin');
    expect(await Payment.count()).toBe(1);
    expect(await BackgroundJob.count({ where: { type: 'fulfillment.submit' } })).toBe(1);
  });

  it('does not treat an unpaid completed session as paid, then pays on async success', async () => {
    const order = await pendingOrder();
    await deliver(stripeEvent('checkout.session.completed', checkoutSessionObject(order, { payment_status: 'unpaid' })));
    await order.reload();
    expect(order.paymentStatus).toBe('pending');
    expect(await BackgroundJob.count({ where: { type: 'fulfillment.submit' } })).toBe(0);

    await deliver(stripeEvent('checkout.session.async_payment_succeeded', checkoutSessionObject(order)));
    await order.reload();
    expect(order.paymentStatus).toBe('paid');
  });

  it('handles out-of-order delivery: a late "expired" never downgrades a paid order', async () => {
    const order = await pendingOrder();
    await deliver(stripeEvent('checkout.session.completed', checkoutSessionObject(order)));
    await deliver(stripeEvent('checkout.session.expired', checkoutSessionObject(order, { status: 'expired', payment_status: 'unpaid' })));
    await order.reload();
    expect(order.paymentStatus).toBe('paid');
  });

  it('expires abandoned checkouts and records async failures', async () => {
    const a = await pendingOrder();
    const b = await pendingOrder();
    await deliver(stripeEvent('checkout.session.expired', checkoutSessionObject(a, { status: 'expired', payment_status: 'unpaid' })));
    await deliver(stripeEvent('checkout.session.async_payment_failed', checkoutSessionObject(b, { payment_status: 'unpaid' })));
    await a.reload();
    await b.reload();
    expect(a.paymentStatus).toBe('expired');
    expect(b.paymentStatus).toBe('failed');
  });

  it('holds fulfillment when a live-mode payment arrives for a test-mode order', async () => {
    const order = await pendingOrder();
    await deliver(stripeEvent('checkout.session.completed', checkoutSessionObject(order, { livemode: true }), true));
    await order.reload();
    expect(order.paymentStatus).toBe('paid');
    expect(order.fulfillmentHoldReason).toBe('payment_mode_mismatch');
    expect(await BackgroundJob.count({ where: { type: 'fulfillment.submit' } })).toBe(0);
  });
});

describe('Stripe refunds', () => {
  it('applies partial and then full refunds from charge.refunded events', async () => {
    const order = await pendingOrder(2);
    const session = checkoutSessionObject(order);
    await deliver(stripeEvent('checkout.session.completed', session));
    await order.reload();
    const pi = order.paymentIntentId!;

    await deliver(stripeEvent('charge.refunded', chargeObject(pi, order.totalCents, 1500, [{ id: 're_test_a', amount: 1500 }])));
    await order.reload();
    expect(order.paymentStatus).toBe('partially_refunded');
    expect(order.refundedCents).toBe(1500);

    await deliver(stripeEvent('charge.refunded', chargeObject(pi, order.totalCents, order.totalCents, [{ id: 're_test_a', amount: 1500 }, { id: 're_test_b', amount: order.totalCents - 1500 }])));
    await order.reload();
    expect(order.paymentStatus).toBe('refunded');
    expect(order.refundedCents).toBe(order.totalCents);
  });

  it('requires explicit confirmation for admin refunds and never double-counts the webhook echo', async () => {
    const order = await pendingOrder(1);
    await deliver(stripeEvent('checkout.session.completed', checkoutSessionObject(order)));
    const { agent, csrf } = await loginAdmin(server);
    const refund = (body: object) => agent.post(`/api/admin/orders/${order.id}/refunds`).set('Origin', ORIGIN).set('X-CSRF-Token', csrf).send(body);

    expect((await refund({ amountCents: 500 })).status).toBe(400);
    expect(gateway.refunds).toHaveLength(0);
    const ok = await refund({ amountCents: 500, confirm: true });
    expect(ok.status).toBe(201);
    expect(gateway.refunds[0]!.idempotencyKey).toMatch(/^refund:/);

    // Stripe then sends refund.created for the same refund: must not be counted twice.
    await deliver(stripeEvent('refund.created', { id: ok.body.providerRefundId, object: 'refund', amount: 500, currency: 'usd', payment_intent: order.paymentIntentId, charge: 'ch_test_1', status: 'succeeded', reason: null }));
    await order.reload();
    expect(order.refundedCents).toBe(500);
    expect(order.paymentStatus).toBe('partially_refunded');
    expect((await refund({ amountCents: order.totalCents, confirm: true })).status).toBe(400); // exceeds refundable balance
  });
});
