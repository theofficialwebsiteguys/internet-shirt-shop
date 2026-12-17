import { Router } from 'express';
import { Op } from 'sequelize';
import { z } from 'zod';
import { getConfig } from '../config/env.js';
import { FulfillmentOrder, Order, OrderItem } from '../database/models/index.js';
import { buildMockCheckoutEvent } from '../integrations/stripe/mock.gateway.js';
import type { JobWorker } from '../jobs/worker.js';
import { noStore, parse, rateLimit } from '../middleware/common.js';
import { audit } from '../modules/admin/audit.service.js';
import { requireAdmin } from '../modules/auth/auth.service.js';
import { getMockProvider, syncFulfillmentOrder } from '../modules/fulfillment/fulfillment.service.js';
import { simulateMockProviderEvent } from '../modules/fulfillment/providers/mock.provider.js';
import { processPaymentEvent } from '../modules/payments/payment-events.service.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { emailField, uuidField } from '../utils/validation.js';

/**
 * DEVELOPMENT-ONLY simulation endpoints. Mounted only when config.devToolsEnabled, which is
 * never true in production (see config/env.ts). They act only on MOCK orders and the MOCK
 * fulfillment provider; nothing here can reach Stripe or Printify.
 */
export function devRouter(deps: { worker: JobWorker | null }): Router {
  const config = getConfig();
  if (config.isProduction || !config.devToolsEnabled) throw new Error('Dev routes must never be mounted in production.');
  const r = Router();
  r.use(noStore, rateLimit({ name: 'dev', windowMs: 60_000, max: 300 }));

  const sessionParam = z.string().regex(/^mock_cs_[A-Za-z0-9_-]{10,80}$/);

  async function loadMockOrder(sessionId: string) {
    const order = await Order.findOne({ where: { checkoutSessionId: sessionId }, include: [{ model: OrderItem, as: 'items' }] });
    if (!order || order.mode !== 'mock') throw notFound('Mock checkout session not found.');
    return order;
  }

  /** The storefront's /checkout/mock page (stand-in for the hosted Stripe page) reads this. */
  r.get('/mock-checkout/:sessionId', async (req, res) => {
    const order = await loadMockOrder(parse(sessionParam, req.params.sessionId));
    res.json({
      orderNumber: order.orderNumber,
      paymentStatus: order.paymentStatus,
      expiresAt: order.checkoutExpiresAt,
      currency: order.currency,
      subtotalCents: order.subtotalCents,
      shippingCents: order.shippingCents,
      totalCents: order.totalCents,
      allowedCountries: config.payments.allowedCountries,
      items: (order.items ?? []).map((i) => ({ name: i.productName, color: i.colorName, size: i.size, quantity: i.quantity, unitPriceCents: i.unitPriceCents, imageUrl: i.imageUrl })),
    });
  });

  const completeSchema = z.object({
    email: emailField,
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().max(40).optional().nullable(),
    address: z.object({
      line1: z.string().trim().min(1).max(200),
      line2: z.string().trim().max(200).optional().nullable(),
      city: z.string().trim().min(1).max(100),
      state: z.string().trim().min(2).max(50),
      postalCode: z.string().trim().min(3).max(20),
      country: z.string().trim().length(2).toUpperCase(),
    }),
  });

  r.post('/mock-checkout/:sessionId/complete', async (req, res) => {
    const sessionId = parse(sessionParam, req.params.sessionId);
    const body = parse(completeSchema, req.body);
    if (!config.payments.allowedCountries.includes(body.address.country)) throw badRequest('Shipping is not available to that country.');
    const order = await loadMockOrder(sessionId);
    if (order.paymentStatus !== 'pending') throw conflict(`This checkout is already ${order.paymentStatus}.`);
    if (order.checkoutExpiresAt && order.checkoutExpiresAt.getTime() < Date.now()) throw conflict('This checkout session has expired.');
    const event = buildMockCheckoutEvent('checkout_completed', sessionId, order, {
      email: body.email,
      name: body.name,
      phone: body.phone ?? null,
      address: { line1: body.address.line1, line2: body.address.line2 ?? null, city: body.address.city, state: body.address.state, postalCode: body.address.postalCode, country: body.address.country },
    });
    await processPaymentEvent(event);
    res.json({ redirectUrl: `${config.appUrl}/checkout/success?session_id=${encodeURIComponent(sessionId)}` });
  });

  r.post('/mock-checkout/:sessionId/:outcome', async (req, res) => {
    const sessionId = parse(sessionParam, req.params.sessionId);
    const outcome = parse(z.enum(['fail', 'expire']), req.params.outcome);
    const order = await loadMockOrder(sessionId);
    await processPaymentEvent(buildMockCheckoutEvent(outcome === 'fail' ? 'async_payment_failed' : 'checkout_expired', sessionId, order, null));
    res.json({ redirectUrl: `${config.appUrl}/checkout/cancel?order=${encodeURIComponent(order.orderNumber)}` });
  });

  // ---- Admin-only simulation tools -----------------------------------------------------------
  r.use(requireAdmin);

  r.post('/fulfillment/:orderId/simulate', async (req, res) => {
    const orderId = parse(uuidField, req.params.orderId);
    const { action } = parse(
      z.object({ action: z.enum(['start_production', 'ship_partial', 'ship_all', 'deliver', 'has_issues', 'unfulfillable', 'provider_cancel']) }),
      req.body,
    );
    const fo = await FulfillmentOrder.findOne({
      where: { orderId, provider: 'mock', externalOrderId: { [Op.ne]: null } },
      order: [['createdAt', 'DESC']],
    });
    if (!fo?.externalOrderId) throw notFound('No mock fulfillment order exists for this order yet.');
    if (fo.provider !== 'mock') throw forbidden('Only mock fulfillment orders can be simulated.');
    await simulateMockProviderEvent(getMockProvider(), fo.externalOrderId, action);
    // Same path a provider webhook takes: an authoritative read of the provider order.
    await syncFulfillmentOrder(fo.id);
    await audit({ type: 'admin', id: req.admin!.id }, 'dev.fulfillment_simulated', 'order', orderId, { action });
    res.json({ ok: true });
  });

  r.post('/fulfillment/next-outcome', async (req, res) => {
    const { outcome } = parse(z.object({ outcome: z.enum(['success', 'reject', 'timeout']) }), req.body);
    const { patchSetting } = await import('../modules/settings/settings.service.js');
    await patchSetting('fulfillment', { mockNextSubmitOutcome: outcome }, { adminId: req.admin!.id });
    res.json({ ok: true, outcome });
  });

  /** Runs every due background job now, so simulations show their effects immediately. */
  r.post('/jobs/drain', async (_req, res) => {
    if (!deps.worker) throw badRequest('Background job processing is disabled in this process.');
    const processed = await deps.worker.drain(200);
    res.json({ processed });
  });

  return r;
}
