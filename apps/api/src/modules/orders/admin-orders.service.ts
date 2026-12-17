import { Op, QueryTypes, type WhereOptions } from 'sequelize';
import { getSequelize } from '../../database/sequelize.js';
import {
  AuditLog,
  BackgroundJob,
  Customer,
  EmailNotification,
  FulfillmentOrder,
  MarketingAttribution,
  Order,
  OrderItem,
  Payment,
  Refund,
  Shipment,
  ShipmentItem,
  type ShippingAddress,
} from '../../database/models/index.js';
import { conflict, notFound } from '../../utils/errors.js';
import { audit, type AuditActor } from '../admin/audit.service.js';
import { trackingUrlFor } from './tracking-token.js';

export interface OrderListQuery {
  q?: string;
  paymentStatus?: string;
  fulfillmentStatus?: string;
  mode?: string;
  from?: Date;
  to?: Date;
  attention?: boolean;
  page: number;
  pageSize: number;
}

export async function listOrders(query: OrderListQuery) {
  const and: WhereOptions<Order>[] = [];
  // Abandoned (pending) checkouts are hidden unless explicitly requested.
  and.push({ paymentStatus: query.paymentStatus ? query.paymentStatus : { [Op.ne]: 'pending' } } as WhereOptions<Order>);
  if (query.fulfillmentStatus) and.push({ fulfillmentStatus: query.fulfillmentStatus } as WhereOptions<Order>);
  if (query.mode) and.push({ mode: query.mode } as WhereOptions<Order>);
  if (query.from) and.push({ createdAt: { [Op.gte]: query.from } });
  if (query.to) and.push({ createdAt: { [Op.lt]: query.to } });
  if (query.attention) and.push({ [Op.or]: [{ fulfillmentHoldReason: { [Op.ne]: null } }, { fulfillmentAttention: { [Op.ne]: null } }] });
  if (query.q) {
    const like = `%${query.q.trim().replace(/[%_]/g, '\\$&')}%`;
    and.push({ [Op.or]: [{ orderNumber: { [Op.iLike]: like } }, { email: { [Op.iLike]: like } }, { customerName: { [Op.iLike]: like } }] });
  }
  const { rows, count } = await Order.findAndCountAll({
    where: { [Op.and]: and },
    order: [['createdAt', 'DESC']],
    limit: query.pageSize,
    offset: (query.page - 1) * query.pageSize,
    include: [{ model: OrderItem, as: 'items', attributes: ['quantity'] }],
    distinct: true,
  });
  return {
    total: count,
    page: query.page,
    pageSize: query.pageSize,
    orders: rows.map((o) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      mode: o.mode,
      createdAt: o.createdAt,
      paidAt: o.paidAt,
      customerName: o.customerName,
      email: o.email,
      units: (o.items ?? []).reduce((s, i) => s + i.quantity, 0),
      totalCents: o.totalCents,
      refundedCents: o.refundedCents,
      currency: o.currency,
      paymentStatus: o.paymentStatus,
      fulfillmentStatus: o.fulfillmentStatus,
      holdReason: o.fulfillmentHoldReason,
      attention: o.fulfillmentAttention,
    })),
  };
}

export async function getOrderDetail(id: string) {
  const order = await Order.findByPk(id, {
    include: [
      { model: OrderItem, as: 'items' },
      { model: Customer, as: 'customer' },
    ],
  });
  if (!order) throw notFound('Order not found.');
  const [payments, refunds, fulfillmentOrders, shipments, attribution, emails, auditLogs] = await Promise.all([
    Payment.findAll({ where: { orderId: id }, order: [['createdAt', 'ASC']] }),
    Refund.findAll({ where: { orderId: id }, order: [['createdAt', 'ASC']] }),
    FulfillmentOrder.findAll({ where: { orderId: id }, order: [['createdAt', 'ASC']] }),
    Shipment.findAll({ where: { orderId: id }, include: [{ model: ShipmentItem, as: 'items' }], order: [['createdAt', 'ASC']] }),
    MarketingAttribution.findOne({ where: { orderId: id } }),
    EmailNotification.findAll({ where: { orderId: id }, order: [['createdAt', 'ASC']], attributes: { exclude: ['payload'] } }),
    AuditLog.findAll({ where: { entityType: 'order', entityId: id }, order: [['createdAt', 'ASC']], limit: 200 }),
  ]);
  const jobs = await getSequelize().query(
    `SELECT id, type, status, attempts, max_attempts AS "maxAttempts", run_at AS "runAt", last_error AS "lastError", updated_at AS "updatedAt"
       FROM background_jobs WHERE payload->>'orderId' = :id OR payload->>'fulfillmentOrderId' IN (SELECT id::text FROM fulfillment_orders WHERE order_id = :id)
      ORDER BY created_at DESC LIMIT 50`,
    { type: QueryTypes.SELECT, replacements: { id } },
  );

  const productionCost = order.actualProductionCostCents ?? order.estimatedProductionCostCents;
  const shippingCost = order.actualFulfillmentShippingCents ?? order.estimatedFulfillmentShippingCents ?? 0;
  const netSales = order.subtotalCents - order.discountCents + order.shippingCents - order.refundedCents;
  const contribution = netSales - productionCost - shippingCost - (order.actualFulfillmentTaxCents ?? 0) - (order.processingFeeCents ?? 0);

  return {
    order: order.toJSON(),
    trackingUrl: order.paidAt ? trackingUrlFor(order.id, order.trackingTokenVersion) : null,
    payments,
    refunds,
    fulfillmentOrders,
    shipments,
    attribution,
    emails,
    auditLogs,
    jobs,
    economics: {
      netSalesCents: netSales,
      productionCostCents: productionCost,
      productionCostIsActual: order.actualProductionCostCents !== null,
      shippingCostCents: shippingCost,
      shippingCostIsActual: order.actualFulfillmentShippingCents !== null,
      fulfillmentTaxCents: order.actualFulfillmentTaxCents,
      processingFeeCents: order.processingFeeCents,
      processingFeeKnown: order.processingFeeCents !== null,
      contributionCents: contribution,
      contributionConfirmed: order.actualProductionCostCents !== null && order.actualFulfillmentShippingCents !== null && order.processingFeeCents !== null,
      refundableCents: Math.max(0, order.totalCents - order.refundedCents),
    },
  };
}

export async function updateOrderNotes(id: string, internalNotes: string | null, actor: AuditActor) {
  const order = await Order.findByPk(id);
  if (!order) throw notFound('Order not found.');
  await order.update({ internalNotes });
  await audit(actor, 'order.notes_updated', 'order', id, {});
}

/** Address corrections are allowed only before the order exists at the fulfillment provider. */
export async function updateShippingAddress(id: string, address: ShippingAddress, actor: AuditActor) {
  const order = await Order.findByPk(id);
  if (!order) throw notFound('Order not found.');
  const created = await FulfillmentOrder.count({ where: { orderId: id, externalOrderId: { [Op.ne]: null }, status: { [Op.ne]: 'cancelled' } } });
  if (created) throw conflict('This order has already been sent to the fulfillment provider. Change the address in the Printify dashboard (if still possible) instead.');
  await order.update({ shippingAddress: address, customerName: address.name ?? order.customerName });
  await audit(actor, 'order.address_updated', 'order', id, {});
}

export async function listJobs(status?: string) {
  return BackgroundJob.findAll({
    where: status ? { status } : {},
    order: [['updatedAt', 'DESC']],
    limit: 100,
  });
}
