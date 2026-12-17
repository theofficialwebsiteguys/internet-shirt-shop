import { Op, UniqueConstraintError } from 'sequelize';
import type { FulfillmentStatus } from '@iss/shared-types';
import { getConfig } from '../../config/env.js';
import { getSequelize } from '../../database/sequelize.js';
import { FulfillmentOrder, Order, OrderItem, Shipment, ShipmentItem } from '../../database/models/index.js';
import type { NormalizedProviderOrder } from '../../integrations/printify/printify.mapper.js';
import { getPrintifyClient } from '../../integrations/registry.js';
import { enqueueJob } from '../../jobs/queue.js';
import { JobError } from '../../jobs/worker.js';
import { conflict, errorMessage, notFound, serviceUnavailable, unprocessable } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { audit, SYSTEM_ACTOR, type AuditActor } from '../admin/audit.service.js';
import { alertOwner, queueEmail } from '../notifications/notification.service.js';
import { fulfillmentRank, nextFulfillmentStatus } from '../orders/order-state.js';
import { getSetting } from '../settings/settings.service.js';
import { MockFulfillmentProvider } from './providers/mock.provider.js';
import { PrintifyFulfillmentProvider } from './providers/printify.provider.js';
import { CANCELLABLE_PROVIDER_STATUSES, ProviderError, type FulfillmentProvider, type ProviderOrderInput } from './providers/provider.js';

/**
 * Automated, retry-safe fulfillment.
 *
 * Invariants:
 *  1. Only orders with payment_status = 'paid' (confirmed by a verified payment event) are submitted.
 *  2. A FulfillmentOrder row (with a stable external reference) is written BEFORE calling the provider.
 *  3. If a create call has an ambiguous outcome, we reconcile by external reference before any retry.
 *     Printify additionally rejects duplicate external_id values (409), which we adopt, not duplicate.
 *  4. A compare-and-set on submission_state ensures only one worker submits at a time; a partial unique
 *     index allows at most one active FulfillmentOrder per order.
 *  5. Mock or Stripe-test orders never reach a real provider unless explicitly allowed.
 *  6. Pausing holds paid orders safely and alerts the owner.
 */

const RECONCILE_GRACE_MS = 2 * 60 * 1000;
const mockProvider = new MockFulfillmentProvider();
let providerOverride: FulfillmentProvider | null = null;

export function setFulfillmentProviderForTesting(provider: FulfillmentProvider | null): void {
  providerOverride = provider;
}

export function getFulfillmentProvider(): FulfillmentProvider {
  if (providerOverride) return providerOverride;
  const config = getConfig();
  if (config.fulfillment.mode === 'mock') return mockProvider;
  const client = getPrintifyClient();
  if (!client || !config.printify.shopId) throw serviceUnavailable('Printify is not configured for real fulfillment.');
  return new PrintifyFulfillmentProvider(client, config.printify.shopId);
}

export function getMockProvider(): MockFulfillmentProvider {
  return mockProvider;
}

export interface PauseState {
  paused: boolean;
  byEnvironment: boolean;
  byAdmin: boolean;
  reason: string | null;
}

export async function getPauseState(): Promise<PauseState> {
  const config = getConfig();
  const settings = await getSetting('fulfillment', { fresh: true });
  const byEnvironment = config.fulfillment.pausedByEnvironment;
  const byAdmin = settings.paused;
  return {
    paused: byEnvironment || byAdmin,
    byEnvironment,
    byAdmin,
    reason: byEnvironment ? 'FULFILLMENT_PAUSED=true in the server environment.' : byAdmin ? settings.pausedReason ?? 'Paused from the admin dashboard.' : null,
  };
}

function requiresApproval(): Promise<boolean> {
  const config = getConfig();
  if (config.fulfillment.mode === 'manual') return Promise.resolve(true);
  if (config.fulfillment.mode === 'automatic') return Promise.resolve(false);
  return getSetting('fulfillment').then((s) => s.mockRequireApproval);
}

export async function requestFulfillment(orderId: string, opts: { transaction?: import('sequelize').Transaction; suffix?: string } = {}) {
  return enqueueJob('fulfillment.submit', { orderId }, {
    uniqueKey: `fulfillment.submit:${orderId}${opts.suffix ? `:${opts.suffix}` : ''}`,
    priority: 10,
    maxAttempts: 12,
    transaction: opts.transaction,
  });
}

// ---------------------------------------------------------------------------
// Validation and safety gates
// ---------------------------------------------------------------------------

interface Hold {
  code: string;
  message: string;
}

async function evaluateHold(order: Order, provider: FulfillmentProvider): Promise<Hold | null> {
  const pause = await getPauseState();
  if (pause.paused) return { code: 'fulfillment_paused', message: `Fulfillment is paused (${pause.reason}). This paid order is held safely and will be submitted when fulfillment resumes.` };
  if (provider.isReal && order.mode === 'mock') {
    return { code: 'mock_order_blocked', message: 'This order was paid in MOCK mode and can never be sent to real fulfillment.' };
  }
  if (provider.isReal && order.mode === 'test' && !getConfig().fulfillment.allowTestPayments) {
    return { code: 'test_payment_blocked', message: 'This order was paid with Stripe TEST mode. It will not be sent to Printify unless FULFILLMENT_ALLOW_TEST_PAYMENTS=true (used only for a controlled integration test).' };
  }
  return null;
}

export function validateOrderForProvider(order: Order, items: OrderItem[], provider: FulfillmentProvider): string[] {
  const problems: string[] = [];
  const a = order.shippingAddress;
  const allowed = getConfig().payments.allowedCountries;
  if (!a) problems.push('Missing shipping address.');
  else {
    if (!a.line1) problems.push('Shipping address line 1 is missing.');
    if (!a.city) problems.push('Shipping city is missing.');
    if (!a.postalCode) problems.push('Shipping postal code is missing.');
    if (!a.country) problems.push('Shipping country is missing.');
    else if (!allowed.includes(a.country)) problems.push(`Shipping country ${a.country} is not supported.`);
    if (a.country === 'US' && !a.state) problems.push('Shipping state is missing.');
  }
  if (!order.email) problems.push('Customer email is missing.');
  if (items.length === 0) problems.push('Order has no items.');
  for (const item of items) {
    if (!item.externalProductId || !item.externalVariantId) {
      problems.push(`"${item.productName}" (${item.colorName}/${item.size}) has no fulfillment mapping.`);
      continue;
    }
    if (provider.isReal) {
      if (item.fulfillmentProvider !== 'printify') problems.push(`"${item.productName}" (${item.colorName}/${item.size}) is a mock/sample product and cannot be fulfilled by Printify.`);
      if (item.externalProductId.startsWith('MOCK') || !/^\d+$/.test(item.externalVariantId)) problems.push(`"${item.productName}" has a mock variant mapping.`);
      if (provider.shopId && item.printifyShopId !== provider.shopId) problems.push(`"${item.productName}" belongs to Printify shop ${item.printifyShopId}, not the configured shop ${provider.shopId}.`);
    }
  }
  return problems;
}

function splitName(full: string | null): { first: string; last: string } {
  const parts = (full ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: 'Customer', last: '-' };
  if (parts.length === 1) return { first: parts[0]!, last: '-' };
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1]! };
}

function buildProviderInput(order: Order, items: OrderItem[], fo: FulfillmentOrder, sendShippingNotification: boolean): ProviderOrderInput {
  const a = order.shippingAddress!;
  const { first, last } = splitName(a.name ?? order.customerName);
  return {
    externalReference: fo.externalReference,
    label: order.orderNumber,
    lineItems: items.map((i) => ({ orderItemId: i.id, productId: i.externalProductId!, variantId: i.externalVariantId!, quantity: i.quantity })),
    address: {
      firstName: first,
      lastName: last,
      email: order.email!,
      phone: a.phone ?? order.phone,
      country: a.country!,
      region: a.state ?? '',
      address1: a.line1!,
      address2: a.line2,
      city: a.city!,
      zip: a.postalCode!,
    },
    sendShippingNotification,
  };
}

// ---------------------------------------------------------------------------
// Submission (job: fulfillment.submit)
// ---------------------------------------------------------------------------

export type SubmitOutcome = 'skipped' | 'held' | 'invalid' | 'awaiting_approval' | 'sent_to_production' | 'failed';

export async function submitOrderForFulfillment(orderId: string): Promise<SubmitOutcome> {
  const order = await Order.findByPk(orderId, { include: [{ model: OrderItem, as: 'items' }] });
  if (!order) throw new JobError(`Order ${orderId} not found`, false);
  const items = order.items ?? [];

  if (order.paymentStatus !== 'paid') {
    logger.info('Fulfillment skipped: order is not in paid status', { orderId, paymentStatus: order.paymentStatus });
    return 'skipped';
  }
  if (order.fulfillmentStatus === 'cancelled') return 'skipped';

  const provider = getFulfillmentProvider();
  const hold = await evaluateHold(order, provider);
  if (hold) {
    await holdOrder(order, hold);
    return 'held';
  }

  const problems = validateOrderForProvider(order, items, provider);
  if (problems.length) {
    await markOrderFulfillmentFailed(order, `Order failed validation: ${problems.join(' ')}`, 'validation');
    return 'invalid';
  }

  // Find or create the submission intent.
  let fo = await FulfillmentOrder.findOne({
    where: { orderId, status: { [Op.ne]: 'cancelled' }, submissionState: { [Op.ne]: 'failed' } },
  });
  if (fo && fo.provider !== provider.name) {
    await holdOrder(order, { code: 'provider_changed', message: `This order already has a ${fo.provider} fulfillment record, but the active provider is ${provider.name}. Review before resubmitting.` });
    return 'held';
  }
  if (!fo) {
    const prior = await FulfillmentOrder.count({ where: { orderId } });
    const externalReference = prior === 0 ? order.orderNumber : `${order.orderNumber}-R${prior + 1}`;
    try {
      fo = await FulfillmentOrder.create({
        orderId,
        provider: provider.name,
        shopId: provider.shopId,
        externalReference,
        externalOrderId: null,
        providerStatus: null,
        attentionReason: null,
        lastError: null,
        totalCostCents: null,
        totalShippingCents: null,
        totalTaxCents: null,
        estimatedShippingCents: null,
        submittedAt: null,
        sentToProductionAt: null,
        approvedByAdminId: null,
        cancelledAt: null,
        lastSyncedAt: null,
      });
    } catch (err) {
      if (!(err instanceof UniqueConstraintError)) throw err;
      throw new JobError('Another worker created the fulfillment record concurrently; retrying.', true, 5_000);
    }
  }

  if (fo.submissionState === 'created') return afterCreated(order, fo, provider);

  if (fo.submissionState === 'in_flight' || fo.submissionState === 'unknown') {
    // Never blindly retry: the previous attempt may have created a chargeable order.
    let existing: NormalizedProviderOrder | null;
    try {
      existing = await provider.findByReference(fo.externalReference);
    } catch (err) {
      throw new JobError(`Reconciliation lookup failed: ${errorMessage(err)}`, true);
    }
    if (existing) {
      await adoptProviderOrder(order, fo, existing.id, null, 'reconciled');
      return afterCreated(order, await fo.reload(), provider);
    }
    const sinceLastAttempt = Date.now() - (fo.submittedAt ?? fo.updatedAt).getTime();
    if (sinceLastAttempt < RECONCILE_GRACE_MS) {
      throw new JobError('Previous submission outcome unknown; waiting before reconciling again.', true, RECONCILE_GRACE_MS - sinceLastAttempt + 1_000);
    }
    logger.warn('Ambiguous submission not found at provider after grace period; resubmitting with the same external reference', { orderId, reference: fo.externalReference });
  }

  // Compare-and-set: exactly one worker moves the intent to in_flight.
  const fromState = fo.submissionState;
  const [claimed] = await FulfillmentOrder.update(
    { submissionState: 'in_flight', submissionAttempts: fo.submissionAttempts + 1, submittedAt: new Date(), lastError: null },
    { where: { id: fo.id, submissionState: fromState } },
  );
  if (claimed === 0) throw new JobError('Submission already in progress by another worker.', true, 30_000);

  const settings = await getSetting('fulfillment');
  const input = buildProviderInput(order, items, fo, settings.printifySendsShippingNotifications);

  let estimate: number | null = null;
  try {
    estimate = await provider.estimateShippingCents(input);
  } catch (err) {
    logger.warn('Shipping estimate failed (non-blocking)', { orderId, error: errorMessage(err) });
  }

  try {
    const created = await provider.createOrder(input);
    await adoptProviderOrder(order, fo, created.id, estimate, created.adoptedExisting ? 'adopted_duplicate' : 'created');
  } catch (err) {
    const pe = err instanceof ProviderError ? err : new ProviderError(errorMessage(err), 'ambiguous');
    if (pe.kind === 'ambiguous') {
      await fo.update({ submissionState: 'unknown', lastError: pe.message.slice(0, 2000) });
      await audit(SYSTEM_ACTOR, 'fulfillment.submission_ambiguous', 'order', order.id, { reference: fo.externalReference, error: pe.message });
      if (fo.submissionAttempts + 1 >= 3) {
        await alertOwner(`fulfillment-ambiguous:${fo.id}`, `Fulfillment outcome unknown for ${order.orderNumber}`, `The provider did not confirm order ${order.orderNumber}. The system will check whether it exists before retrying; no duplicate will be created.\n\nLast error: ${pe.message}`, { orderId: order.id, adminPath: `/admin/orders/${order.id}` });
      }
      throw new JobError(`Ambiguous provider response; will reconcile: ${pe.message}`, true, RECONCILE_GRACE_MS);
    }
    if (pe.kind === 'retryable') {
      await fo.update({ submissionState: 'pending', lastError: pe.message.slice(0, 2000) });
      throw new JobError(`Provider temporarily unavailable: ${pe.message}`, true);
    }
    await fo.update({ submissionState: 'failed', status: 'failed', lastError: pe.message.slice(0, 2000) });
    await markOrderFulfillmentFailed(order, `The fulfillment provider rejected the order: ${pe.message}`, 'provider_rejected');
    return 'failed';
  }
  return afterCreated(order, await fo.reload(), provider);
}

async function adoptProviderOrder(order: Order, fo: FulfillmentOrder, externalOrderId: string, estimate: number | null, how: string) {
  await getSequelize().transaction(async (transaction) => {
    await fo.update(
      {
        externalOrderId,
        submissionState: 'created',
        status: nextFulfillmentStatus(fo.status, 'awaiting_approval', true),
        estimatedShippingCents: estimate ?? fo.estimatedShippingCents,
        lastError: null,
      },
      { transaction },
    );
    await order.update(
      {
        fulfillmentStatus: nextFulfillmentStatus(order.fulfillmentStatus, 'awaiting_approval', true),
        fulfillmentHoldReason: null,
        estimatedFulfillmentShippingCents: estimate ?? order.estimatedFulfillmentShippingCents,
      },
      { transaction },
    );
    await audit(SYSTEM_ACTOR, `fulfillment.order_${how}`, 'order', order.id, { provider: fo.provider, externalOrderId, reference: fo.externalReference }, transaction);
  });
}

async function afterCreated(order: Order, fo: FulfillmentOrder, provider: FulfillmentProvider): Promise<SubmitOutcome> {
  await enqueueJob('fulfillment.sync', { fulfillmentOrderId: fo.id }, { uniqueKey: `fulfillment.sync:${fo.id}:created`, delayMs: 15_000 });
  if (fo.status !== 'awaiting_approval') return fulfillmentRank(fo.status) >= fulfillmentRank('submitted') ? 'sent_to_production' : 'awaiting_approval';
  if (await requiresApproval()) {
    await alertOwner(`approval-needed:${order.id}`, `Order ${order.orderNumber} is awaiting production approval`, `A paid order is ready. Review it and approve production in the admin dashboard.${provider.isReal ? ' Approving will cause Printify to charge your account.' : ' (Mock mode: no real order will be produced.)'}`, { orderId: order.id, adminPath: `/admin/orders/${order.id}` });
    return 'awaiting_approval';
  }
  await sendToProduction(order, fo, provider, SYSTEM_ACTOR);
  return 'sent_to_production';
}

async function sendToProduction(order: Order, fo: FulfillmentOrder, provider: FulfillmentProvider, actor: AuditActor): Promise<void> {
  await order.reload();
  if (order.paymentStatus !== 'paid') throw conflict(`Payment status is "${order.paymentStatus}". Production was not started.`);
  const pause = await getPauseState();
  if (pause.paused) throw conflict(`Fulfillment is paused: ${pause.reason}`);
  if (!fo.externalOrderId) throw conflict('The provider order has not been created yet.');

  try {
    await provider.sendToProduction(fo.externalOrderId);
  } catch (err) {
    const pe = err instanceof ProviderError ? err : new ProviderError(errorMessage(err), 'ambiguous');
    if (pe.kind !== 'ambiguous') throw unprocessable(`The provider refused to start production: ${pe.message}`);
    // Ambiguous: read back the authoritative state before deciding.
    const remote = await provider.getOrder(fo.externalOrderId);
    if (fulfillmentRank(remote.status) < fulfillmentRank('submitted')) throw serviceUnavailable(`Could not confirm production start: ${pe.message}. Try again.`);
  }
  await getSequelize().transaction(async (transaction) => {
    await fo.update(
      {
        status: nextFulfillmentStatus(fo.status, 'submitted', true),
        sentToProductionAt: new Date(),
        approvedByAdminId: actor.type === 'admin' ? actor.id ?? null : null,
      },
      { transaction },
    );
    await order.update({ fulfillmentStatus: nextFulfillmentStatus(order.fulfillmentStatus, 'submitted', true), fulfillmentHoldReason: null }, { transaction });
    await audit(actor, 'fulfillment.sent_to_production', 'order', order.id, { externalOrderId: fo.externalOrderId, provider: fo.provider }, transaction);
  });
  await enqueueJob('fulfillment.sync', { fulfillmentOrderId: fo.id }, { uniqueKey: `fulfillment.sync:${fo.id}:production`, delayMs: 30_000 });
}

async function holdOrder(order: Order, hold: Hold): Promise<void> {
  const changed = order.fulfillmentHoldReason !== hold.code;
  await order.update({ fulfillmentHoldReason: hold.code, fulfillmentAttention: hold.message });
  if (changed) {
    await audit(SYSTEM_ACTOR, 'fulfillment.held', 'order', order.id, { reason: hold.code });
    await alertOwner(`hold:${order.id}:${hold.code}`, `Order ${order.orderNumber} is on hold`, hold.message, { orderId: order.id, adminPath: `/admin/orders/${order.id}` });
  }
}

async function markOrderFulfillmentFailed(order: Order, message: string, code: string): Promise<void> {
  await order.update({
    fulfillmentStatus: nextFulfillmentStatus(order.fulfillmentStatus, 'failed', true),
    fulfillmentAttention: message.slice(0, 4000),
    fulfillmentHoldReason: code,
  });
  await audit(SYSTEM_ACTOR, 'fulfillment.failed', 'order', order.id, { code, message });
  await alertOwner(`fulfillment-failed:${order.id}:${code}:${order.updatedAt.getTime()}`, `Fulfillment failed for ${order.orderNumber}`, message, { orderId: order.id, adminPath: `/admin/orders/${order.id}` });
}

// ---------------------------------------------------------------------------
// Admin actions
// ---------------------------------------------------------------------------

async function activeFulfillmentOrder(orderId: string): Promise<FulfillmentOrder | null> {
  return FulfillmentOrder.findOne({
    where: { orderId, status: { [Op.ne]: 'cancelled' }, submissionState: { [Op.ne]: 'failed' } },
    order: [['createdAt', 'DESC']],
  });
}

export async function approveProduction(orderId: string, actor: AuditActor): Promise<void> {
  const order = await Order.findByPk(orderId);
  if (!order) throw notFound('Order not found.');
  const fo = await activeFulfillmentOrder(orderId);
  if (!fo || fo.submissionState !== 'created') throw conflict('This order has not been created at the fulfillment provider yet.');
  if (fo.status !== 'awaiting_approval') throw conflict(`This order is already "${fo.status}".`);
  await sendToProduction(order, fo, getFulfillmentProvider(), actor);
}

/** Re-queue held orders after unpausing. */
export async function releaseHeldOrders(actor: AuditActor): Promise<number> {
  const pause = await getPauseState();
  if (pause.paused) throw conflict(`Fulfillment is still paused: ${pause.reason}`);
  const held = await Order.findAll({
    where: { paymentStatus: 'paid', fulfillmentStatus: 'not_submitted', fulfillmentHoldReason: 'fulfillment_paused' },
  });
  for (const order of held) {
    await order.update({ fulfillmentHoldReason: null, fulfillmentAttention: null });
    await requestFulfillment(order.id, { suffix: `release:${Date.now()}` });
  }
  await audit(actor, 'fulfillment.released_held_orders', 'fulfillment', null, { count: held.length });
  return held.length;
}

/** Safe retry: reconciles an ambiguous submission, or resubmits after a definitive failure. */
export async function retryFulfillment(orderId: string, actor: AuditActor): Promise<void> {
  const order = await Order.findByPk(orderId);
  if (!order) throw notFound('Order not found.');
  if (order.paymentStatus !== 'paid') throw conflict(`Only paid orders can be fulfilled (payment status: ${order.paymentStatus}).`);
  if (order.fulfillmentStatus === 'cancelled') throw conflict('This order was cancelled.');
  const active = await activeFulfillmentOrder(orderId);
  if (active?.submissionState === 'created') throw conflict('This order already exists at the fulfillment provider.');
  if (order.fulfillmentStatus === 'failed' || order.fulfillmentHoldReason) {
    await order.update({ fulfillmentStatus: 'not_submitted', fulfillmentAttention: null, fulfillmentHoldReason: null });
  }
  await audit(actor, 'fulfillment.retry_requested', 'order', order.id, {});
  await requestFulfillment(order.id, { suffix: `retry:${Date.now()}` });
}

export async function cancelFulfillment(orderId: string, actor: AuditActor, opts: { notifyCustomer: boolean; reason: string | null }): Promise<{ providerCancelled: boolean }> {
  const order = await Order.findByPk(orderId);
  if (!order) throw notFound('Order not found.');
  if (order.fulfillmentStatus === 'cancelled') throw conflict('Fulfillment is already cancelled.');
  const fo = await activeFulfillmentOrder(orderId);
  let providerCancelled = false;

  if (fo?.externalOrderId) {
    const provider = getFulfillmentProvider();
    if (provider.name !== fo.provider) throw conflict(`This order was submitted to ${fo.provider}, but the active provider is ${provider.name}.`);
    // Check the ACTUAL provider status first; Printify only cancels before production.
    const remote = await provider.getOrder(fo.externalOrderId);
    if (!CANCELLABLE_PROVIDER_STATUSES.has(remote.providerStatus)) {
      await applyProviderState(fo, remote);
      throw conflict(`The provider reports this order as "${remote.providerStatus}". It can no longer be cancelled; consider a refund instead.`);
    }
    const cancelled = await provider.cancelOrder(fo.externalOrderId);
    await applyProviderState(fo, cancelled);
    providerCancelled = true;
  } else if (fo && (fo.submissionState === 'in_flight' || fo.submissionState === 'unknown')) {
    throw conflict('A submission to the provider is still being reconciled. Wait a few minutes and try again.');
  }

  await getSequelize().transaction(async (transaction) => {
    await order.update({ fulfillmentStatus: 'cancelled', cancelledAt: new Date(), fulfillmentHoldReason: 'cancelled_by_admin' }, { transaction });
    if (fo && !fo.externalOrderId) await fo.update({ status: 'cancelled', cancelledAt: new Date() }, { transaction });
    await audit(actor, 'fulfillment.cancelled', 'order', order.id, { providerCancelled, reason: opts.reason }, transaction);
    if (opts.notifyCustomer && order.email) {
      await queueEmail({ type: 'cancellation', recipient: order.email, orderId: order.id, dedupeKey: `cancellation:${order.id}`, payload: { reason: opts.reason }, transaction });
    }
  });
  return { providerCancelled };
}

// ---------------------------------------------------------------------------
// Synchronization (job: fulfillment.sync) and webhook-driven reconciliation
// ---------------------------------------------------------------------------

export async function syncFulfillmentOrder(fulfillmentOrderId: string): Promise<void> {
  const fo = await FulfillmentOrder.findByPk(fulfillmentOrderId);
  if (!fo || !fo.externalOrderId) return;
  const provider = getFulfillmentProvider();
  if (provider.name !== fo.provider) {
    logger.warn('Skipping sync: fulfillment order belongs to a different provider than the active mode', { fulfillmentOrderId, provider: fo.provider });
    return;
  }
  const remote = await provider.getOrder(fo.externalOrderId);
  await applyProviderState(fo, remote);
}

export async function applyProviderState(fo: FulfillmentOrder, remote: NormalizedProviderOrder): Promise<void> {
  const newShipmentIds: string[] = [];
  let attentionChanged = false;
  let providerCancelled = false;

  await getSequelize().transaction(async (transaction) => {
    const order = await Order.findByPk(fo.orderId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!order) return;
    await fo.reload({ transaction });
    const items = await OrderItem.findAll({ where: { orderId: order.id }, transaction });

    const foStatus = nextFulfillmentStatus(fo.status, remote.status, true);
    attentionChanged = Boolean(remote.attention) && fo.attentionReason !== remote.attention;
    providerCancelled = foStatus === 'cancelled' && fo.status !== 'cancelled';
    const confirmedCosts = fulfillmentRank(foStatus) >= fulfillmentRank('submitted') && foStatus !== 'cancelled';

    await fo.update(
      {
        providerStatus: remote.providerStatus,
        status: foStatus,
        attentionRequired: Boolean(remote.attention),
        attentionReason: remote.attention,
        totalCostCents: remote.totalCostCents ?? fo.totalCostCents,
        totalShippingCents: remote.totalShippingCents ?? fo.totalShippingCents,
        totalTaxCents: remote.totalTaxCents ?? fo.totalTaxCents,
        sentToProductionAt: fo.sentToProductionAt ?? remote.sentToProductionAt,
        cancelledAt: foStatus === 'cancelled' ? fo.cancelledAt ?? new Date() : fo.cancelledAt,
        lastSyncedAt: new Date(),
      },
      { transaction },
    );

    // Map provider line items back to our immutable order items (by our external line id first).
    const providerLineToItem = new Map<string, OrderItem>();
    for (const li of remote.lineItems) {
      const item = items.find((i) => i.id === li.externalLineId) ??
        items.find((i) => i.externalProductId === li.productId && i.externalVariantId === li.variantId);
      if (!item) continue;
      if (li.id) providerLineToItem.set(li.id, item);
      await item.update({ externalLineItemId: li.id ?? item.externalLineItemId, providerLineStatus: li.status }, { transaction });
    }

    // Shipments (support multiple and partial shipments).
    for (const [index, s] of remote.shipments.entries()) {
      const externalKey = `${fo.provider}:${fo.externalOrderId}:${s.carrier ?? 'carrier'}:${s.trackingNumber ?? `idx${index}`}`.slice(0, 200);
      const existing = await Shipment.findOne({ where: { externalKey }, transaction });
      if (existing) {
        if (s.deliveredAt && !existing.deliveredAt) await existing.update({ deliveredAt: s.deliveredAt, status: 'delivered' }, { transaction });
        continue;
      }
      const shipment = await Shipment.create(
        {
          orderId: order.id,
          fulfillmentOrderId: fo.id,
          externalKey,
          carrier: s.carrier,
          trackingNumber: s.trackingNumber,
          trackingUrl: s.trackingUrl,
          status: s.deliveredAt ? 'delivered' : 'shipped',
          shippedAt: new Date(),
          deliveredAt: s.deliveredAt,
          customerNotifiedAt: null,
        },
        { transaction },
      );
      const shippedItems = s.lineItemIds.length
        ? s.lineItemIds.map((id) => providerLineToItem.get(id)).filter((i): i is OrderItem => Boolean(i))
        : items;
      for (const item of new Set(shippedItems)) {
        await ShipmentItem.create({ shipmentId: shipment.id, orderItemId: item.id, quantity: item.quantity }, { transaction });
      }
      newShipmentIds.push(shipment.id);
    }

    // Aggregate order fulfillment status from shipped quantities.
    const shipments = await Shipment.findAll({ where: { orderId: order.id }, include: [{ model: ShipmentItem, as: 'items' }], transaction });
    let aggregate: FulfillmentStatus = foStatus;
    if (shipments.length) {
      const shippedQty = new Map<string, number>();
      for (const sh of shipments) for (const si of sh.items ?? []) shippedQty.set(si.orderItemId, (shippedQty.get(si.orderItemId) ?? 0) + si.quantity);
      const allShipped = items.every((i) => (shippedQty.get(i.id) ?? 0) >= i.quantity || i.providerLineStatus === 'canceled');
      const allDelivered = shipments.every((sh) => sh.deliveredAt);
      aggregate = allShipped ? (allDelivered ? 'delivered' : 'shipped') : 'partially_shipped';
    }
    const updates: Partial<Order> = {
      fulfillmentStatus: nextFulfillmentStatus(order.fulfillmentStatus, aggregate, true),
      fulfillmentAttention: remote.attention ?? (order.fulfillmentHoldReason ? order.fulfillmentAttention : null),
    };
    if (confirmedCosts) {
      updates.actualProductionCostCents = remote.totalCostCents;
      updates.actualFulfillmentShippingCents = remote.totalShippingCents;
      updates.actualFulfillmentTaxCents = remote.totalTaxCents;
    }
    await order.update(updates, { transaction });
    if (fo.status !== foStatus || newShipmentIds.length) {
      await audit({ type: 'system' }, 'fulfillment.status_synced', 'order', order.id, { providerStatus: remote.providerStatus, status: updates.fulfillmentStatus, newShipments: newShipmentIds.length }, transaction);
    }

    if (order.email) {
      for (const shipmentId of newShipmentIds) {
        await queueEmail({
          type: 'shipment',
          recipient: order.email,
          orderId: order.id,
          dedupeKey: `shipment:${shipmentId}`,
          payload: { shipmentId, partial: updates.fulfillmentStatus === 'partially_shipped' },
          transaction,
        });
        await Shipment.update({ customerNotifiedAt: new Date() }, { where: { id: shipmentId }, transaction });
      }
    }
  });

  if (attentionChanged) {
    await alertOwner(`attention:${fo.id}:${remote.providerStatus}`, `Fulfillment needs attention`, remote.attention ?? 'Provider reported an issue.', { orderId: fo.orderId, adminPath: `/admin/orders/${fo.orderId}` });
  }
  if (providerCancelled) {
    await alertOwner(`provider-cancelled:${fo.id}`, 'Fulfillment order cancelled', 'The fulfillment provider reports this order as cancelled. Review whether the customer needs a refund or a replacement.', { orderId: fo.orderId, adminPath: `/admin/orders/${fo.orderId}` });
  }
}

/** Scheduled safety net for missed webhooks and ambiguous submissions. */
export async function reconcileOpenFulfillmentOrders(): Promise<{ resubmitChecks: number; syncs: number }> {
  let provider: FulfillmentProvider;
  try {
    provider = getFulfillmentProvider();
  } catch {
    return { resubmitChecks: 0, syncs: 0 };
  }
  const bucket = Math.floor(Date.now() / (15 * 60 * 1000));
  const ambiguous = await FulfillmentOrder.findAll({
    where: { provider: provider.name, submissionState: { [Op.in]: ['unknown', 'in_flight'] }, updatedAt: { [Op.lt]: new Date(Date.now() - RECONCILE_GRACE_MS) } },
  });
  for (const fo of ambiguous) await requestFulfillment(fo.orderId, { suffix: `reconcile:${bucket}` });

  const open = await FulfillmentOrder.findAll({
    where: {
      provider: provider.name,
      submissionState: 'created',
      status: { [Op.in]: ['awaiting_approval', 'submitted', 'in_production', 'partially_shipped', 'shipped'] },
      [Op.or]: [{ lastSyncedAt: null }, { lastSyncedAt: { [Op.lt]: new Date(Date.now() - 30 * 60 * 1000) } }],
    },
    limit: 200,
  });
  for (const fo of open) {
    await enqueueJob('fulfillment.sync', { fulfillmentOrderId: fo.id }, { uniqueKey: `fulfillment.sync:${fo.id}:reconcile:${bucket}` });
  }
  return { resubmitChecks: ambiguous.length, syncs: open.length };
}
