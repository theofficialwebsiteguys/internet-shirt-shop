import type { FulfillmentStatus, TrackingResponse, TrackingTimelineEntry } from '@iss/shared-types';
import { Order, OrderItem, Shipment, ShipmentItem } from '../../database/models/index.js';
import { notFound } from '../../utils/errors.js';
import { queueEmail } from '../notifications/notification.service.js';
import { getSetting } from '../settings/settings.service.js';
import { FULFILLMENT_LABELS, fulfillmentRank, PAID_STATES } from './order-state.js';
import { hashTrackingToken, isPlausibleTrackingToken } from './tracking-token.js';

/**
 * Public, token-protected order tracking. Exposes only what the customer needs: no production
 * costs, payment identifiers, internal notes, full street address or admin data.
 */
export async function getTrackingByToken(token: string): Promise<TrackingResponse> {
  if (!isPlausibleTrackingToken(token)) throw notFound('Order not found.');
  const order = await Order.findOne({
    where: { trackingTokenHash: hashTrackingToken(token) },
    include: [
      { model: OrderItem, as: 'items' },
      { model: Shipment, as: 'shipments', include: [{ model: ShipmentItem, as: 'items', include: [{ model: OrderItem, as: 'orderItem' }] }] },
    ],
  });
  // Unpaid checkouts are not trackable orders.
  if (!order || !PAID_STATES.has(order.paymentStatus)) throw notFound('Order not found.');

  const business = await getSetting('business');
  const items = order.items ?? [];
  const shipments = ((order as unknown as { shipments?: Shipment[] }).shipments ?? []).sort((a, b) => (a.shippedAt?.getTime() ?? 0) - (b.shippedAt?.getTime() ?? 0));
  const status = order.fulfillmentStatus as FulfillmentStatus;
  const labels = FULFILLMENT_LABELS[status];
  const rank = fulfillmentRank(status);
  const firstShipped = shipments[0]?.shippedAt ?? null;
  const delivered = shipments.length > 0 && shipments.every((s) => s.deliveredAt) ? shipments.map((s) => s.deliveredAt!).sort((a, b) => b.getTime() - a.getTime())[0]! : null;

  const timeline: TrackingTimelineEntry[] = [
    { label: 'Order placed', at: order.paidAt?.toISOString() ?? order.createdAt.toISOString(), complete: true },
    { label: 'In production', at: null, complete: rank >= fulfillmentRank('submitted') },
    { label: shipments.length > 1 ? 'Shipments sent' : 'Shipped', at: firstShipped?.toISOString() ?? null, complete: rank >= fulfillmentRank('partially_shipped') },
    { label: 'Delivered', at: delivered?.toISOString() ?? null, complete: status === 'delivered' },
  ];
  if (status === 'cancelled') timeline.push({ label: 'Cancelled', at: order.cancelledAt?.toISOString() ?? null, complete: true });

  const a = order.shippingAddress;
  return {
    orderNumber: order.orderNumber,
    orderDate: (order.paidAt ?? order.createdAt).toISOString(),
    paymentStatus: order.paymentStatus,
    fulfillmentStatus: status,
    statusLabel: labels.label,
    statusDescription: labels.description,
    currency: order.currency,
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    shippingCents: order.shippingCents,
    taxCents: order.taxCents,
    totalCents: order.totalCents,
    refundedCents: order.refundedCents,
    items: items.map((i) => ({
      productName: i.productName, productSlug: i.productSlug, color: i.colorName, size: i.size,
      quantity: i.quantity, unitPriceCents: i.unitPriceCents, lineTotalCents: i.lineSubtotalCents, imageUrl: i.imageUrl,
    })),
    shipments: shipments.map((s) => ({
      carrier: s.carrier ? s.carrier.toUpperCase() : null,
      trackingNumber: s.trackingNumber,
      trackingUrl: s.trackingUrl,
      shippedAt: s.shippedAt?.toISOString() ?? null,
      deliveredAt: s.deliveredAt?.toISOString() ?? null,
      items: (s.items ?? []).map((si) => ({ productName: si.orderItem?.productName ?? 'Item', color: si.orderItem?.colorName ?? '', size: si.orderItem?.size ?? '', quantity: si.quantity })),
    })),
    timeline,
    shipTo: { name: a?.name ?? null, city: a?.city ?? null, region: a?.state ?? null, country: a?.country ?? null },
    support: { email: business.contactEmail, hours: business.supportHours },
  };
}

/**
 * Email-based lookup. Always returns the same response whether or not an order matched, so it
 * cannot be used to discover orders or email addresses. The link is emailed, never displayed.
 */
export async function requestTrackingLink(email: string, orderNumber: string): Promise<void> {
  const order = await Order.findOne({ where: { orderNumber: orderNumber.trim().toUpperCase(), email: email.trim().toLowerCase() } });
  if (!order || !PAID_STATES.has(order.paymentStatus) || !order.email) return;
  const hourBucket = Math.floor(Date.now() / (60 * 60 * 1000));
  await queueEmail({ type: 'tracking_link', recipient: order.email, orderId: order.id, dedupeKey: `tracking_link:${order.id}:${hourBucket}` });
}
