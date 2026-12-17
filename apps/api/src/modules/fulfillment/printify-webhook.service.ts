import { getConfig } from '../../config/env.js';
import { FulfillmentOrder, Product } from '../../database/models/index.js';
import { verifyPrintifySignature } from '../../integrations/printify/printify.mapper.js';
import { PRINTIFY_WEBHOOK_TOPICS, type PrintifyWebhookEvent } from '../../integrations/printify/printify.types.js';
import { getPrintifyClient } from '../../integrations/registry.js';
import { enqueueJob } from '../../jobs/queue.js';
import { AppError, badRequest, serviceUnavailable } from '../../utils/errors.js';
import { audit, type AuditActor } from '../admin/audit.service.js';
import { alertOwner } from '../notifications/notification.service.js';
import { recordWebhookEvent, finishWebhookEvent } from '../payments/webhook-ledger.js';

/**
 * Printify webhooks. Signature: X-Pfy-Signature: sha256=<hex HMAC-SHA256(raw body, secret)>.
 *
 * Webhook payloads are treated only as a hint: each order event triggers an authoritative
 * GET of the order from Printify (fulfillment.sync), so missed, duplicated or out-of-order
 * deliveries cannot corrupt state. Events are de-duplicated by Printify's event id.
 */
export async function handlePrintifyWebhook(rawBody: Buffer, signature: string | undefined): Promise<{ status: string }> {
  const secret = getConfig().printify.webhookSecret;
  if (!secret) throw serviceUnavailable('Printify webhooks are not configured.');
  if (!verifyPrintifySignature(rawBody, signature, secret)) {
    throw new AppError(401, 'invalid_signature', 'Invalid webhook signature.');
  }

  let event: PrintifyWebhookEvent;
  try {
    event = JSON.parse(rawBody.toString('utf8')) as PrintifyWebhookEvent;
  } catch {
    throw badRequest('Malformed JSON.');
  }
  if (!event?.id || !event.type || !event.resource?.id) throw badRequest('Unexpected webhook payload.');

  const ledger = await recordWebhookEvent({
    provider: 'printify',
    eventId: String(event.id),
    eventType: event.type,
    resourceId: String(event.resource.id),
    livemode: null,
    eventCreatedAt: event.created_at ? new Date(event.created_at) : null,
    summary: { type: event.type, resourceType: event.resource.type, status: (event.resource.data as { status?: string } | null)?.status ?? null },
  });
  if (ledger.duplicate) return { status: 'duplicate' };

  try {
    let outcome: 'processed' | 'ignored' = 'processed';
    if (event.type.startsWith('order:')) {
      const fo = await FulfillmentOrder.findOne({ where: { provider: 'printify', externalOrderId: String(event.resource.id) } });
      if (!fo) {
        // e.g. an order from a future marketplace channel fulfilled natively by Printify: never create anything from it.
        outcome = 'ignored';
      } else {
        await enqueueJob('fulfillment.sync', { fulfillmentOrderId: fo.id }, { uniqueKey: `fulfillment.sync:${fo.id}:evt:${event.id}`, priority: 20 });
      }
    } else if (event.type === 'product:updated' || event.type === 'product:deleted') {
      const product = await Product.findOne({ where: { printifyProductId: String(event.resource.id) } });
      if (product) {
        await enqueueJob('catalog.sync_product', { productId: product.id }, { uniqueKey: `catalog.sync_product:${product.id}:evt:${event.id}` });
      } else {
        outcome = 'ignored';
      }
    } else if (event.type === 'shop:disconnected') {
      await alertOwner(`printify-shop-disconnected:${event.id}`, 'Printify shop disconnected', 'Printify reports that the shop was disconnected. Orders cannot be fulfilled until it is reconnected. Pause fulfillment if necessary.', { adminPath: '/admin/integrations' });
    } else {
      outcome = 'ignored';
    }
    await finishWebhookEvent(ledger.id, outcome);
    return { status: outcome };
  } catch (err) {
    await finishWebhookEvent(ledger.id, 'failed', err);
    throw err;
  }
}

export function printifyWebhookUrl(): string {
  return `${getConfig().apiUrl}/api/webhooks/printify`;
}

/** Admin utility: register the required topics for this site's webhook URL (idempotent). */
export async function registerPrintifyWebhooks(actor: AuditActor): Promise<{ created: string[]; existing: string[]; url: string }> {
  const config = getConfig();
  const client = getPrintifyClient();
  if (!client) throw serviceUnavailable('PRINTIFY_API_TOKEN is not configured.');
  if (!config.printify.shopId) throw serviceUnavailable('PRINTIFY_SHOP_ID is not configured.');
  if (!config.printify.webhookSecret) throw serviceUnavailable('PRINTIFY_WEBHOOK_SECRET is not configured.');
  const url = printifyWebhookUrl();
  if (!url.startsWith('https://')) throw badRequest('Printify must reach the webhook over public HTTPS. Set API_URL to your deployed https:// API origin.');

  const current = await client.listWebhooks(config.printify.shopId);
  const existing = current.filter((w) => w.url === url).map((w) => w.topic);
  const created: string[] = [];
  for (const topic of PRINTIFY_WEBHOOK_TOPICS) {
    if (existing.includes(topic)) continue;
    await client.createWebhook(config.printify.shopId, topic, url, config.printify.webhookSecret);
    created.push(topic);
  }
  await audit(actor, 'integrations.printify_webhooks_registered', 'integration', 'printify', { created, url });
  return { created, existing, url };
}
