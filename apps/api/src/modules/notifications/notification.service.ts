import { QueryTypes, type Transaction } from 'sequelize';
import { getConfig } from '../../config/env.js';
import { getSequelize } from '../../database/sequelize.js';
import { EmailNotification, Order, OrderItem, Shipment, ShipmentItem } from '../../database/models/index.js';
import { getEmailTransport } from '../../integrations/registry.js';
import {
  cancellationEmail,
  internalAlertEmail,
  orderConfirmationEmail,
  refundEmail,
  shipmentEmail,
  supportAcknowledgementEmail,
  supportForwardEmail,
  trackingLinkEmail,
  type EmailBrand,
  type OrderEmailData,
  type RenderedEmail,
} from '../../integrations/email/email.templates.js';
import { enqueueJob } from '../../jobs/queue.js';
import { JobError } from '../../jobs/worker.js';
import { errorMessage } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { getSetting } from '../settings/settings.service.js';
import { trackingUrlFor } from '../orders/tracking-token.js';

/**
 * Email ledger + delivery.
 *
 * Every email is first recorded in `email_notifications` with a unique `dedupe_key`
 * (e.g. "order_confirmation:<orderId>"), then delivered by a background job. Re-queuing the
 * same key is a no-op, so retries, duplicate webhooks and crashes never double-send.
 * Content is rendered at send time from current data.
 */

export type EmailType =
  | 'order_confirmation'
  | 'shipment'
  | 'cancellation'
  | 'refund'
  | 'support_acknowledgement'
  | 'support_forward'
  | 'tracking_link'
  | 'internal_alert';

export interface QueueEmailInput {
  type: EmailType;
  recipient: string;
  dedupeKey: string;
  orderId?: string | null;
  payload?: Record<string, unknown>;
  category?: 'transactional' | 'internal';
  transaction?: Transaction;
}

export async function queueEmail(input: QueueEmailInput): Promise<{ id: string; created: boolean }> {
  const rows = await getSequelize().query<{ id: string }>(
    `INSERT INTO email_notifications (id, order_id, type, category, recipient, subject, dedupe_key, status, payload, created_at, updated_at)
     VALUES (gen_random_uuid(), :orderId, :type, :category, :recipient, :subject, :dedupeKey, 'pending', CAST(:payload AS jsonb), now(), now())
     ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    {
      type: QueryTypes.SELECT,
      replacements: {
        orderId: input.orderId ?? null,
        type: input.type,
        category: input.category ?? (input.type === 'internal_alert' || input.type === 'support_forward' ? 'internal' : 'transactional'),
        recipient: input.recipient.trim().toLowerCase(),
        subject: `(${input.type})`,
        dedupeKey: input.dedupeKey,
        payload: JSON.stringify(input.payload ?? {}),
      },
      transaction: input.transaction,
    },
  );
  if (!rows[0]) {
    const existing = await EmailNotification.findOne({ where: { dedupeKey: input.dedupeKey }, transaction: input.transaction });
    return { id: existing!.id, created: false };
  }
  await enqueueJob('email.send', { notificationId: rows[0].id }, {
    uniqueKey: `email.send:${rows[0].id}`, priority: 50, maxAttempts: 6, transaction: input.transaction,
  });
  return { id: rows[0].id, created: true };
}

/** Admin "resend": a new ledger row with a distinct key, deliberately bypassing de-duplication. */
export async function resendEmail(notificationId: string): Promise<string> {
  const original = await EmailNotification.findByPk(notificationId);
  if (!original) throw new Error('Notification not found');
  const { id } = await queueEmail({
    type: original.type as EmailType,
    recipient: original.recipient,
    orderId: original.orderId,
    payload: original.payload,
    category: original.category,
    dedupeKey: `${original.dedupeKey}:resend:${Date.now()}`,
  });
  return id;
}

/**
 * Internal alert to the owner. Recorded even when OWNER_ALERT_EMAIL is unset so it is still
 * visible in the admin dashboard; delivery is skipped (suppressed) in that case.
 */
export async function alertOwner(
  dedupeKey: string,
  title: string,
  message: string,
  opts: { orderId?: string | null; adminPath?: string; transaction?: Transaction } = {},
): Promise<void> {
  const config = getConfig();
  const business = await getSetting('business');
  const recipient = config.email.ownerAlertEmail ?? business.contactEmail ?? 'owner-alerts@unconfigured.invalid';
  logger.warn(`Owner alert: ${title}`, { dedupeKey });
  await queueEmail({
    type: 'internal_alert',
    category: 'internal',
    recipient,
    dedupeKey: `alert:${dedupeKey}`,
    orderId: opts.orderId ?? null,
    payload: { title, message, adminPath: opts.adminPath ?? null },
    transaction: opts.transaction,
  });
}

// ---------------------------------------------------------------------------
// Rendering & delivery (job handler)
// ---------------------------------------------------------------------------

async function brand(): Promise<EmailBrand> {
  const [storefront, business] = await Promise.all([getSetting('storefront'), getSetting('business')]);
  return {
    storeName: storefront.storeName,
    appUrl: getConfig().appUrl,
    supportEmail: business.contactEmail,
    businessName: business.legalName,
    businessAddress: business.displayAddress,
  };
}

export async function buildOrderEmailData(orderId: string): Promise<OrderEmailData & { order: Order; items: OrderItem[] }> {
  const order = await Order.findByPk(orderId, { include: [{ model: OrderItem, as: 'items' }] });
  if (!order) throw new JobError(`Order ${orderId} not found`, false);
  const items = order.items ?? [];
  const a = order.shippingAddress;
  const shipTo = a ? [a.name, a.line1, a.line2, [a.city, a.state, a.postalCode].filter(Boolean).join(', '), a.country].filter(Boolean).join('\n') : null;
  return {
    order,
    items,
    orderNumber: order.orderNumber,
    customerName: order.customerName,
    currency: order.currency,
    lines: items.map((i) => ({ name: i.productName, color: i.colorName, size: i.size, quantity: i.quantity, lineTotalCents: i.lineSubtotalCents })),
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    shippingCents: order.shippingCents,
    taxCents: order.taxCents,
    totalCents: order.totalCents,
    trackingUrl: trackingUrlFor(order.id, order.trackingTokenVersion),
    shipTo,
  };
}

async function render(notification: EmailNotification): Promise<RenderedEmail> {
  const b = await brand();
  const p = notification.payload as Record<string, unknown>;
  switch (notification.type as EmailType) {
    case 'order_confirmation':
      return orderConfirmationEmail(b, await buildOrderEmailData(notification.orderId!));
    case 'shipment': {
      const data = await buildOrderEmailData(notification.orderId!);
      const shipment = await Shipment.findByPk(String(p['shipmentId']), {
        include: [{ model: ShipmentItem, as: 'items', include: [{ model: OrderItem, as: 'orderItem' }] }],
      });
      if (!shipment) throw new JobError('Shipment not found', false);
      const shippedLines = (shipment.items ?? []).map((si) => ({
        name: si.orderItem?.productName ?? 'Item', color: si.orderItem?.colorName ?? '', size: si.orderItem?.size ?? '', quantity: si.quantity,
      }));
      return shipmentEmail(b, {
        ...data,
        carrier: shipment.carrier,
        trackingNumber: shipment.trackingNumber,
        carrierTrackingUrl: shipment.trackingUrl,
        shippedLines,
        partial: Boolean(p['partial']),
      });
    }
    case 'cancellation':
      return cancellationEmail(b, { ...(await buildOrderEmailData(notification.orderId!)), reason: (p['reason'] as string) ?? null });
    case 'refund': {
      const data = await buildOrderEmailData(notification.orderId!);
      return refundEmail(b, { ...data, refundCents: Number(p['amountCents']), fullRefund: Boolean(p['fullRefund']) });
    }
    case 'support_acknowledgement':
      return supportAcknowledgementEmail(b, { name: String(p['name'] ?? ''), topic: String(p['topic'] ?? 'your order') });
    case 'support_forward':
      return supportForwardEmail(b, {
        name: String(p['name'] ?? ''), email: String(p['email'] ?? ''), orderNumber: (p['orderNumber'] as string) ?? null,
        topic: String(p['topic'] ?? ''), message: String(p['message'] ?? ''),
      });
    case 'tracking_link': {
      const order = await Order.findByPk(notification.orderId!);
      if (!order) throw new JobError('Order not found', false);
      return trackingLinkEmail(b, { orderNumber: order.orderNumber, trackingUrl: trackingUrlFor(order.id, order.trackingTokenVersion) });
    }
    case 'internal_alert':
      return internalAlertEmail(b, {
        title: String(p['title'] ?? 'Alert'),
        message: String(p['message'] ?? ''),
        adminUrl: p['adminPath'] ? `${getConfig().appUrl}${String(p['adminPath'])}` : null,
      });
  }
}

export async function sendEmailJob(payload: Record<string, unknown>): Promise<void> {
  const notification = await EmailNotification.findByPk(String(payload['notificationId']));
  if (!notification) throw new JobError('Email notification not found', false);
  if (notification.status === 'sent' || notification.status === 'suppressed') return;

  if (notification.recipient.endsWith('.invalid')) {
    await notification.update({ status: 'suppressed', lastError: 'No recipient configured (set OWNER_ALERT_EMAIL or the business contact email).' });
    return;
  }

  const rendered = await render(notification);
  const transport = getEmailTransport();
  await notification.update({ subject: rendered.subject.slice(0, 300), attempts: notification.attempts + 1, provider: transport.name });
  try {
    const business = await getSetting('business');
    const result = await transport.send({
      to: notification.recipient,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      // Support forwards reply straight to the customer; customer emails reply to the business inbox.
      replyTo: notification.type === 'support_forward'
        ? (typeof notification.payload['email'] === 'string' ? notification.payload['email'] : null)
        : notification.category === 'transactional' ? business.contactEmail : null,
    });
    await notification.update({ status: 'sent', sentAt: new Date(), providerMessageId: result.messageId, lastError: null });
  } catch (err) {
    await notification.update({ status: 'failed', lastError: errorMessage(err).slice(0, 2000) });
    throw err; // the job retries with backoff
  }
}
