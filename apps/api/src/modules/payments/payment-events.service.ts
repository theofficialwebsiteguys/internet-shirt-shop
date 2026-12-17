import { Op, type Transaction } from 'sequelize';
import type { OrderMode } from '@iss/shared-types';
import { getConfig } from '../../config/env.js';
import { getSequelize } from '../../database/sequelize.js';
import { Customer, Order, Payment, Refund } from '../../database/models/index.js';
import type { NormalizedCharge, NormalizedDispute, NormalizedRefund, NormalizedSession, PaymentEvent } from '../../integrations/stripe/payment-gateway.js';
import { getPaymentGateway, getStripeGateway } from '../../integrations/registry.js';
import { enqueueJob } from '../../jobs/queue.js';
import { JobError } from '../../jobs/worker.js';
import { badRequest, conflict, errorMessage, notFound } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { audit, type AuditActor } from '../admin/audit.service.js';
import { requestFulfillment } from '../fulfillment/fulfillment.service.js';
import { alertOwner, queueEmail } from '../notifications/notification.service.js';
import { canTransitionToPaid, derivePaymentStatus, PAID_STATES } from '../orders/order-state.js';
import { finishWebhookEvent, recordWebhookEvent } from './webhook-ledger.js';

/**
 * Single entry point for payment events from Stripe webhooks, mock checkout simulation and
 * reconciliation reads. Every handler is idempotent and monotonic:
 *  - a paid order never returns to pending/expired/failed;
 *  - duplicate events are recorded once in webhook_events and skipped;
 *  - fulfillment is requested at most once per order (unique job key).
 */

const WEBHOOK_ACTOR: AuditActor = { type: 'webhook' };

export async function processPaymentEvent(event: PaymentEvent): Promise<'processed' | 'duplicate' | 'ignored'> {
  const resourceId =
    'session' in event ? event.session.id : 'charge' in event ? event.charge.id : 'refund' in event ? event.refund.id : 'dispute' in event ? event.dispute.id : null;
  const ledger = await recordWebhookEvent({
    provider: event.provider,
    eventId: event.eventId,
    eventType: event.type,
    resourceId,
    livemode: event.livemode,
    eventCreatedAt: event.createdAt,
    summary: summarize(event),
  });
  if (ledger.duplicate) return 'duplicate';

  try {
    let outcome: 'processed' | 'ignored' = 'processed';
    switch (event.kind) {
      case 'checkout_completed':
        if (event.session.paymentStatus === 'paid' || event.session.paymentStatus === 'no_payment_required') {
          await markOrderPaid(event.session, event);
        } else {
          // Completed but funds not yet available (delayed method): wait for async_payment_succeeded.
          await recordPendingDetails(event.session);
        }
        break;
      case 'async_payment_succeeded':
        await markOrderPaid(event.session, event);
        break;
      case 'async_payment_failed':
        await markOrderUnpaid(event.session, 'failed');
        break;
      case 'checkout_expired':
        await markOrderUnpaid(event.session, 'expired');
        break;
      case 'charge_refunded':
        await reconcileCharge(event.charge);
        break;
      case 'refund_updated':
        await upsertRefundFromProvider(event.refund, event.provider);
        break;
      case 'dispute_created':
      case 'dispute_closed':
        await handleDispute(event.dispute, event.kind === 'dispute_created');
        break;
      case 'ignored':
        outcome = 'ignored';
        break;
    }
    await finishWebhookEvent(ledger.id, outcome);
    return outcome;
  } catch (err) {
    await finishWebhookEvent(ledger.id, 'failed', err);
    throw err;
  }
}

function summarize(event: PaymentEvent): Record<string, unknown> {
  const base: Record<string, unknown> = { kind: event.kind };
  if ('session' in event) Object.assign(base, { orderId: event.session.orderId, paymentStatus: event.session.paymentStatus, amountTotal: event.session.amountTotalCents });
  if ('charge' in event) Object.assign(base, { paymentIntentId: event.charge.paymentIntentId, refunded: event.charge.amountRefundedCents });
  if ('refund' in event) Object.assign(base, { paymentIntentId: event.refund.paymentIntentId, amount: event.refund.amountCents, status: event.refund.status });
  if ('dispute' in event) Object.assign(base, { paymentIntentId: event.dispute.paymentIntentId, status: event.dispute.status });
  return base;
}

async function findOrderForSession(session: NormalizedSession, transaction: Transaction): Promise<Order | null> {
  if (session.orderId) {
    const byId = await Order.findByPk(session.orderId, { transaction, lock: transaction.LOCK.UPDATE });
    if (byId) return byId;
  }
  return Order.findOne({ where: { checkoutSessionId: session.id }, transaction, lock: transaction.LOCK.UPDATE });
}

function expectedMode(livemode: boolean, provider: 'stripe' | 'mock'): OrderMode {
  return provider === 'mock' ? 'mock' : livemode ? 'live' : 'test';
}

async function upsertCustomer(order: Order, session: NormalizedSession, transaction: Transaction): Promise<string | null> {
  const email = session.customer.email?.trim().toLowerCase();
  if (!email) return null;
  const [customer] = await Customer.findOrCreate({
    where: { mode: order.mode, email },
    defaults: { mode: order.mode, email, fullName: session.customer.name, phone: session.customer.phone, notes: null, firstOrderAt: new Date(), lastOrderAt: new Date() },
    transaction,
  });
  await customer.update(
    {
      fullName: session.customer.name ?? customer.fullName,
      phone: session.customer.phone ?? customer.phone,
      firstOrderAt: customer.firstOrderAt ?? new Date(),
      lastOrderAt: new Date(),
    },
    { transaction },
  );
  return customer.id;
}

export async function markOrderPaid(session: NormalizedSession, event: Pick<PaymentEvent, 'provider' | 'livemode' | 'eventId'>): Promise<void> {
  let paidNow = false;
  let orderId: string | null = null;
  await getSequelize().transaction(async (transaction) => {
    const order = await findOrderForSession(session, transaction);
    if (!order) {
      logger.error('Paid checkout session does not match any order', { sessionId: session.id });
      await alertOwner(`unmatched-payment:${session.id}`, 'Payment received for an unknown order', `Checkout session ${session.id} was paid but no matching order exists. Review it in the Stripe dashboard.`, { transaction });
      return;
    }
    orderId = order.id;
    if (!canTransitionToPaid(order.paymentStatus)) return; // already paid / refunded / disputed: duplicate

    const attention: string[] = [];
    if (order.mode !== expectedMode(event.livemode, event.provider)) {
      attention.push(`Payment mode mismatch: order is ${order.mode} but the payment event is ${event.livemode ? 'live' : 'test'}.`);
    }
    if (order.checkoutSessionId && order.checkoutSessionId !== session.id) {
      attention.push(`Paid via checkout session ${session.id}, not the most recent session for this order.`);
    }
    if (session.currency !== order.currency) attention.push(`Currency mismatch: ${session.currency} vs ${order.currency}.`);
    if (session.amountSubtotalCents !== null && session.amountSubtotalCents !== order.subtotalCents) {
      attention.push(`Subtotal mismatch: Stripe ${session.amountSubtotalCents} vs order ${order.subtotalCents}.`);
    }

    const discount = session.amountDiscountCents;
    const shipping = session.amountShippingCents;
    const tax = session.amountTaxCents;
    const total = session.amountTotalCents ?? order.subtotalCents - discount + shipping + tax;
    // Keep the stored totals internally consistent (DB check constraint) even if Stripe applied
    // a discount to shipping; the authoritative total is what the customer actually paid.
    const reconciledDiscount = Math.max(0, order.subtotalCents + shipping + tax - total);
    if (reconciledDiscount !== discount) attention.push(`Discount reconciled from ${discount} to ${reconciledDiscount} to match the amount paid.`);

    const customerId = await upsertCustomer(order, session, transaction);
    await order.update(
      {
        paymentStatus: 'paid',
        paidAt: new Date(),
        paymentIntentId: session.paymentIntentId,
        checkoutSessionId: order.checkoutSessionId ?? session.id,
        customerId: customerId ?? order.customerId,
        email: session.customer.email?.toLowerCase() ?? order.email,
        customerName: session.customer.name ?? session.shipping?.name ?? order.customerName,
        phone: session.customer.phone ?? order.phone,
        shippingAddress: session.shipping ?? order.shippingAddress,
        discountCents: reconciledDiscount,
        shippingCents: shipping,
        taxCents: tax,
        totalCents: total,
        discountDetails: reconciledDiscount ? { source: event.provider, amountCents: reconciledDiscount } : null,
        fulfillmentAttention: attention.length ? attention.join(' ') : order.fulfillmentAttention,
        fulfillmentHoldReason: attention.some((a) => a.startsWith('Payment mode mismatch')) ? 'payment_mode_mismatch' : order.fulfillmentHoldReason,
      },
      { transaction },
    );

    await Payment.findOrCreate({
      where: session.paymentIntentId ? { provider: event.provider, paymentIntentId: session.paymentIntentId } : { provider: event.provider, checkoutSessionId: session.id },
      defaults: {
        orderId: order.id,
        provider: event.provider,
        livemode: event.livemode,
        checkoutSessionId: session.id,
        paymentIntentId: session.paymentIntentId,
        chargeId: null,
        status: 'succeeded',
        amountCents: total,
        currency: session.currency,
        feeCents: null,
        netCents: null,
        paymentMethodType: null,
      },
      transaction,
    });

    await audit(WEBHOOK_ACTOR, 'payment.succeeded', 'order', order.id, { eventId: event.eventId, amount: total, provider: event.provider, attention }, transaction);

    if (order.email) {
      await queueEmail({ type: 'order_confirmation', recipient: order.email, orderId: order.id, dedupeKey: `order_confirmation:${order.id}`, transaction });
    }
    if (order.fulfillmentHoldReason === 'payment_mode_mismatch') {
      await alertOwner(`payment-mode-mismatch:${order.id}`, `Order ${order.orderNumber} held: payment mode mismatch`, attention.join('\n'), { orderId: order.id, adminPath: `/admin/orders/${order.id}`, transaction });
    } else {
      // Durable fulfillment request, created in the same transaction as the payment record.
      await requestFulfillment(order.id, { transaction });
    }
    if (session.paymentIntentId) {
      await enqueueJob('payment.fetch_fee', { orderId: order.id, paymentIntentId: session.paymentIntentId }, { uniqueKey: `payment.fetch_fee:${session.paymentIntentId}`, delayMs: 60_000, transaction });
    }
    paidNow = true;
  });
  if (paidNow) logger.info('Order paid', { orderId });
}

async function recordPendingDetails(session: NormalizedSession): Promise<void> {
  await getSequelize().transaction(async (transaction) => {
    const order = await findOrderForSession(session, transaction);
    if (!order || order.paymentStatus !== 'pending') return;
    await order.update(
      {
        email: session.customer.email?.toLowerCase() ?? order.email,
        customerName: session.customer.name ?? order.customerName,
        phone: session.customer.phone ?? order.phone,
        shippingAddress: session.shipping ?? order.shippingAddress,
        paymentIntentId: session.paymentIntentId ?? order.paymentIntentId,
      },
      { transaction },
    );
    await audit(WEBHOOK_ACTOR, 'payment.processing', 'order', order.id, { sessionId: session.id }, transaction);
  });
}

async function markOrderUnpaid(session: NormalizedSession, status: 'failed' | 'expired'): Promise<void> {
  await getSequelize().transaction(async (transaction) => {
    const order = await findOrderForSession(session, transaction);
    if (!order) return;
    if (order.paymentStatus !== 'pending') return; // never downgrade a paid order
    // A newer session may exist for this order; only the current session can expire it.
    if (order.checkoutSessionId && order.checkoutSessionId !== session.id) return;
    await order.update({ paymentStatus: status, expiredAt: status === 'expired' ? new Date() : order.expiredAt }, { transaction });
    await audit(WEBHOOK_ACTOR, `payment.${status}`, 'order', order.id, { sessionId: session.id }, transaction);
  });
}

// ---------------------------------------------------------------------------
// Refunds and disputes
// ---------------------------------------------------------------------------

async function orderForPaymentIntent(paymentIntentId: string | null, transaction: Transaction): Promise<{ order: Order; payment: Payment } | null> {
  if (!paymentIntentId) return null;
  const payment = await Payment.findOne({ where: { paymentIntentId }, transaction });
  if (!payment) return null;
  const order = await Order.findByPk(payment.orderId, { transaction, lock: transaction.LOCK.UPDATE });
  return order ? { order, payment } : null;
}

async function recomputeRefundTotals(order: Order, payment: Payment, transaction: Transaction, providerRefundedTotal?: number): Promise<{ refunded: number; previous: number }> {
  const succeeded = await Refund.sum('amountCents', { where: { orderId: order.id, status: 'succeeded' }, transaction });
  const refunded = Math.max(Number(succeeded || 0), providerRefundedTotal ?? 0);
  const previous = order.refundedCents;
  const disputeOpen = order.paymentStatus === 'disputed';
  const status = derivePaymentStatus({ paid: true, totalCents: order.totalCents, refundedCents: refunded, disputeOpen, fallback: order.paymentStatus });
  await order.update({ refundedCents: refunded, paymentStatus: status }, { transaction });
  await payment.update({
    amountRefundedCents: refunded,
    status: status === 'refunded' ? 'refunded' : status === 'partially_refunded' ? 'partially_refunded' : status === 'disputed' ? 'disputed' : 'succeeded',
  }, { transaction });
  return { refunded, previous };
}

export async function upsertRefundFromProvider(refund: NormalizedRefund, provider: 'stripe' | 'mock', initiatedByAdminId: string | null = null, note: string | null = null): Promise<void> {
  let notify: { orderId: string; email: string; amount: number; full: boolean } | null = null;
  await getSequelize().transaction(async (transaction) => {
    const match = await orderForPaymentIntent(refund.paymentIntentId, transaction);
    if (!match) {
      logger.warn('Refund does not match a known payment', { refundId: refund.id });
      return;
    }
    const { order, payment } = match;
    const [row, created] = await Refund.findOrCreate({
      where: { provider, providerRefundId: refund.id },
      defaults: {
        orderId: order.id, paymentId: payment.id, provider, providerRefundId: refund.id, amountCents: refund.amountCents,
        currency: refund.currency, status: refund.status, reason: refund.reason, note, initiatedByAdminId,
      },
      transaction,
    });
    const becameSucceeded = (created && refund.status === 'succeeded') || (!created && row.status !== 'succeeded' && refund.status === 'succeeded');
    if (!created) await row.update({ status: refund.status, amountCents: refund.amountCents }, { transaction });
    await recomputeRefundTotals(order, payment, transaction);
    if (becameSucceeded) {
      await audit(WEBHOOK_ACTOR, 'payment.refund_succeeded', 'order', order.id, { refundId: refund.id, amount: refund.amountCents }, transaction);
      if (order.email) notify = { orderId: order.id, email: order.email, amount: refund.amountCents, full: order.paymentStatus === 'refunded' };
      await queueRefundEmail(notify, refund.id, transaction);
    }
  });
}

async function queueRefundEmail(n: { orderId: string; email: string; amount: number; full: boolean } | null, refundId: string, transaction: Transaction) {
  if (!n) return;
  await queueEmail({ type: 'refund', recipient: n.email, orderId: n.orderId, dedupeKey: `refund:${refundId}`, payload: { amountCents: n.amount, fullRefund: n.full }, transaction });
}

async function reconcileCharge(charge: NormalizedCharge): Promise<void> {
  for (const refund of charge.refunds) await upsertRefundFromProvider(refund, 'stripe');
  await getSequelize().transaction(async (transaction) => {
    const match = await orderForPaymentIntent(charge.paymentIntentId, transaction);
    if (!match) return;
    await match.payment.update({ chargeId: charge.id }, { transaction });
    // charge.amount_refunded is authoritative even if individual refund events were missed.
    await recomputeRefundTotals(match.order, match.payment, transaction, charge.amountRefundedCents);
  });
}

async function handleDispute(dispute: NormalizedDispute, opened: boolean): Promise<void> {
  let orderRef: Order | null = null;
  await getSequelize().transaction(async (transaction) => {
    const match = await orderForPaymentIntent(dispute.paymentIntentId, transaction);
    if (!match) return;
    const { order, payment } = match;
    orderRef = order;
    if (opened) {
      await order.update({ paymentStatus: 'disputed' }, { transaction });
      await payment.update({ status: 'disputed' }, { transaction });
    } else {
      // Closed: won/warning_closed restore the money-based status; lost stays disputed for review.
      if (dispute.status !== 'lost') {
        const refunded = order.refundedCents;
        const status = derivePaymentStatus({ paid: true, totalCents: order.totalCents, refundedCents: refunded, disputeOpen: false, fallback: 'paid' });
        await order.update({ paymentStatus: status }, { transaction });
      }
    }
    await audit(WEBHOOK_ACTOR, opened ? 'payment.dispute_opened' : 'payment.dispute_closed', 'order', order.id, { disputeId: dispute.id, status: dispute.status }, transaction);
  });
  const o = orderRef as Order | null;
  if (o) {
    await alertOwner(`dispute:${dispute.id}:${dispute.status}`, `Dispute ${opened ? 'opened' : 'closed'} for ${o.orderNumber}`, `Stripe dispute ${dispute.id} is now "${dispute.status}". Respond in the Stripe dashboard if action is needed.`, { orderId: o.id, adminPath: `/admin/orders/${o.id}` });
  }
}

// ---------------------------------------------------------------------------
// Admin refunds
// ---------------------------------------------------------------------------

export async function createAdminRefund(orderId: string, amountCents: number, opts: { reason: 'requested_by_customer' | 'duplicate' | 'fraudulent' | null; note: string | null; actor: AuditActor }): Promise<Refund | null> {
  const order = await Order.findByPk(orderId);
  if (!order) throw notFound('Order not found.');
  if (!PAID_STATES.has(order.paymentStatus)) throw conflict(`Order payment status is "${order.paymentStatus}"; nothing to refund.`);
  if (!order.paymentIntentId) throw conflict('No payment intent recorded for this order.');
  const refundable = order.totalCents - order.refundedCents;
  if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > refundable) {
    throw badRequest(`Refund amount must be between 1 cent and the refundable balance (${refundable} cents).`);
  }
  const gateway = getPaymentGateway();
  // Deterministic idempotency key: double-clicking the same refund cannot refund twice.
  const idempotencyKey = `refund:${order.id}:${order.refundedCents}:${amountCents}`;
  const refund = await gateway.createRefund({
    paymentIntentId: order.paymentIntentId,
    amountCents,
    reason: opts.reason,
    idempotencyKey,
    metadata: { orderId: order.id, orderNumber: order.orderNumber },
  });
  await upsertRefundFromProvider(refund, gateway.name, opts.actor.type === 'admin' ? opts.actor.id ?? null : null, opts.note);
  await audit(opts.actor, 'payment.refund_requested', 'order', order.id, { amount: amountCents, refundId: refund.id, status: refund.status, note: opts.note });
  return Refund.findOne({ where: { provider: gateway.name, providerRefundId: refund.id } });
}

// ---------------------------------------------------------------------------
// Reconciliation (missed webhooks) and fees
// ---------------------------------------------------------------------------

export async function reconcileCheckoutSession(order: Order): Promise<void> {
  if (!order.checkoutSessionId || getConfig().payments.mode !== 'stripe') return;
  const session = await getStripeGateway().retrieveCheckoutSession(order.checkoutSessionId);
  const base = { provider: 'stripe' as const, livemode: session.livemode, createdAt: new Date() };
  if (session.paymentStatus === 'paid') {
    await processPaymentEvent({ ...base, kind: 'checkout_completed', type: 'reconcile.checkout_session', eventId: `reconcile:paid:${session.id}`, session });
  } else if (session.status === 'expired') {
    await processPaymentEvent({ ...base, kind: 'checkout_expired', type: 'reconcile.checkout_session', eventId: `reconcile:expired:${session.id}`, session });
  }
}

/** Scheduled: catch payments whose webhooks were missed and expire abandoned mock checkouts. */
export async function reconcilePendingCheckouts(): Promise<{ checked: number }> {
  const config = getConfig();
  const stale = await Order.findAll({
    where: {
      paymentStatus: 'pending',
      createdAt: { [Op.lt]: new Date(Date.now() - 10 * 60_000), [Op.gt]: new Date(Date.now() - 3 * 24 * 60 * 60_000) },
    },
    limit: 100,
  });
  for (const order of stale) {
    try {
      if (order.mode === 'mock' || config.payments.mode === 'mock') {
        if (order.checkoutExpiresAt && order.checkoutExpiresAt.getTime() < Date.now()) {
          await order.update({ paymentStatus: 'expired', expiredAt: new Date() });
        }
      } else {
        await reconcileCheckoutSession(order);
      }
    } catch (err) {
      logger.warn('Checkout reconciliation failed', { orderId: order.id, error: errorMessage(err) });
    }
  }
  return { checked: stale.length };
}

export async function fetchPaymentFeeJob(payload: Record<string, unknown>): Promise<void> {
  const paymentIntentId = String(payload['paymentIntentId']);
  const payment = await Payment.findOne({ where: { paymentIntentId } });
  if (!payment) throw new JobError('Payment not found', false);
  if (payment.feeCents !== null) return;
  const gateway = getPaymentGateway();
  if (gateway.name !== payment.provider) return;
  const info = await gateway.getPaymentFee(paymentIntentId);
  if (!info) throw new JobError('Charge not available yet', true, 5 * 60_000);
  if (info.feeCents === null && payment.provider === 'stripe') throw new JobError('Balance transaction not available yet', true, 10 * 60_000);
  await getSequelize().transaction(async (transaction) => {
    await payment.update({ chargeId: info.chargeId ?? payment.chargeId, feeCents: info.feeCents, netCents: info.netCents, paymentMethodType: info.paymentMethodType }, { transaction });
    // Fees are only ever recorded from the processor; unknown fees stay null (never estimated as actual).
    if (info.feeCents !== null) await Order.update({ processingFeeCents: info.feeCents }, { where: { id: payment.orderId }, transaction });
  });
}
