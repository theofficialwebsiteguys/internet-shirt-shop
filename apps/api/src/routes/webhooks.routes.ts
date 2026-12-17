import express, { Router } from 'express';
import { getConfig } from '../config/env.js';
import { getStripeGateway } from '../integrations/registry.js';
import { noStore } from '../middleware/common.js';
import { handlePrintifyWebhook } from '../modules/fulfillment/printify-webhook.service.js';
import { processPaymentEvent } from '../modules/payments/payment-events.service.js';
import { AppError, serviceUnavailable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

/**
 * Provider webhooks. Mounted BEFORE the JSON body parser: signatures are computed over the exact
 * raw bytes, so the body is read here as a Buffer and parsed only after verification.
 * A non-2xx response makes the provider retry; processing is idempotent, so retries are safe.
 */
export function webhooksRouter(): Router {
  const r = Router();
  r.use(noStore, express.raw({ type: () => true, limit: '1mb' }));

  r.post('/stripe', async (req, res) => {
    if (getConfig().payments.mode !== 'stripe') throw serviceUnavailable('Stripe payments are not enabled.');
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    let event;
    try {
      event = getStripeGateway().constructEvent(raw, req.header('stripe-signature') ?? undefined);
    } catch (err) {
      logger.warn('Rejected Stripe webhook: signature verification failed', { requestId: req.requestId, reason: err instanceof Error ? err.message.slice(0, 120) : 'unknown' });
      throw new AppError(400, 'invalid_signature', 'Webhook signature verification failed.');
    }
    const result = await processPaymentEvent(event);
    res.json({ received: true, result });
  });

  r.post('/printify', async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const result = await handlePrintifyWebhook(raw, req.header('x-pfy-signature') ?? undefined);
    res.json({ received: true, ...result });
  });

  return r;
}
