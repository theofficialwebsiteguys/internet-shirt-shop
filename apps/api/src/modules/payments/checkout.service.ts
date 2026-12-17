import { Op, QueryTypes, UniqueConstraintError } from 'sequelize';
import type {
  AttributionInput,
  CartLineInput,
  CartValidationResponse,
  CheckoutResponse,
  CheckoutStatusResponse,
  OrderMode,
  ValidatedCartLine,
} from '@iss/shared-types';
import { getConfig } from '../../config/env.js';
import { getSequelize } from '../../database/sequelize.js';
import { Collection, MarketingAttribution, Order, OrderItem, Product, ProductImage, ProductVariant } from '../../database/models/index.js';
import { getPaymentGateway } from '../../integrations/registry.js';
import { sha256Hex } from '../../utils/crypto.js';
import { AppError, badRequest, conflict, errorMessage, notFound, serviceUnavailable, unprocessable } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { multiplyCents, sumCents } from '../../utils/money.js';
import { audit } from '../admin/audit.service.js';
import { quoteShipping, type ShippingCalculation } from '../shipping/shipping.service.js';
import { getSetting } from '../settings/settings.service.js';
import { hashTrackingToken, deriveTrackingToken, trackingUrlFor } from '../orders/tracking-token.js';
import { PAID_STATES } from '../orders/order-state.js';

export const MAX_LINES = 20;
export const MAX_QUANTITY_PER_LINE = 10;
export const MAX_TOTAL_UNITS = 50;

// ---------------------------------------------------------------------------
// Availability gate
// ---------------------------------------------------------------------------

export async function checkoutAvailability(): Promise<{ available: boolean; reason: string | null; mode: OrderMode }> {
  const config = getConfig();
  if (config.payments.mode === 'mock') {
    return config.devToolsEnabled
      ? { available: true, reason: null, mode: 'mock' }
      : { available: false, reason: 'Checkout is not available.', mode: 'mock' };
  }
  const mode: OrderMode = config.payments.stripeKeyMode === 'live' ? 'live' : 'test';
  if (mode === 'live') {
    if (!config.payments.liveCheckoutEnabled) return { available: false, reason: 'Checkout is not open yet.', mode };
    const checkout = await getSetting('checkout');
    if (!checkout.salesTaxReviewed) return { available: false, reason: 'Checkout is not open yet.', mode };
  }
  return { available: true, reason: null, mode };
}

// ---------------------------------------------------------------------------
// Cart validation (server-authoritative pricing)
// ---------------------------------------------------------------------------

interface ResolvedLine {
  variant: ProductVariant;
  product: Product;
  quantity: number;
  imageUrl: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeLines(items: CartLineInput[]): CartLineInput[] {
  if (!Array.isArray(items) || items.length === 0) throw badRequest('Your cart is empty.');
  if (items.length > MAX_LINES) throw badRequest(`A cart may contain at most ${MAX_LINES} different items.`);
  const merged = new Map<string, number>();
  for (const item of items) {
    if (typeof item?.variantId !== 'string' || !UUID.test(item.variantId)) throw badRequest('Invalid product variant.', undefined, 'invalid_variant');
    if (!Number.isInteger(item.quantity) || item.quantity < 1) throw badRequest('Quantities must be whole numbers of at least 1.');
    merged.set(item.variantId, (merged.get(item.variantId) ?? 0) + item.quantity);
  }
  const lines = [...merged.entries()].map(([variantId, quantity]) => ({ variantId, quantity }));
  if (lines.some((l) => l.quantity > MAX_QUANTITY_PER_LINE)) throw badRequest(`You can order up to ${MAX_QUANTITY_PER_LINE} of each item.`);
  if (lines.reduce((s, l) => s + l.quantity, 0) > MAX_TOTAL_UNITS) throw badRequest(`Orders are limited to ${MAX_TOTAL_UNITS} items.`);
  return lines;
}

function variantImage(product: Product, variant: ProductVariant): string | null {
  const images = (product.images ?? []).filter((i) => !i.isHidden);
  return (
    images.find((i) => i.colorName === variant.colorName && i.view === 'front')?.src ??
    images.find((i) => i.colorName === variant.colorName)?.src ??
    images.find((i) => i.isDefault)?.src ??
    images[0]?.src ??
    null
  );
}

async function resolveLines(lines: CartLineInput[]): Promise<{ resolved: ResolvedLine[]; results: ValidatedCartLine[] }> {
  const variants = await ProductVariant.findAll({
    where: { id: { [Op.in]: lines.map((l) => l.variantId) } },
    include: [{ model: Product, as: 'product', include: [{ model: ProductImage, as: 'images' }, { model: Collection, as: 'collection' }] }],
  });
  const byId = new Map(variants.map((v) => [v.id, v]));
  const liveMode = getConfig().payments.stripeKeyMode === 'live' && getConfig().payments.mode === 'stripe';
  const resolved: ResolvedLine[] = [];
  const results: ValidatedCartLine[] = [];

  for (const line of lines) {
    const variant = byId.get(line.variantId);
    const product = variant?.product;
    let issue: string | null = null;
    if (!variant || !product) issue = 'This item is no longer available.';
    else if (product.status !== 'published') issue = 'This item is no longer available.';
    else if (!variant.isPurchasable) issue = 'This color and size is currently unavailable.';
    else if (liveMode && (product.fulfillmentProvider !== 'printify' || variant.source !== 'printify')) issue = 'This item is not available for purchase.';

    const imageUrl = variant && product ? variantImage(product, variant) : null;
    const unit = variant?.priceCents ?? 0;
    results.push({
      variantId: line.variantId,
      productId: product?.id ?? null,
      productSlug: product?.slug ?? null,
      productName: product?.name ?? null,
      color: variant?.colorName ?? null,
      size: variant?.size ?? null,
      imageUrl,
      unitPriceCents: unit,
      quantity: line.quantity,
      lineTotalCents: issue ? 0 : multiplyCents(unit, line.quantity),
      available: !issue,
      maxQuantity: MAX_QUANTITY_PER_LINE,
      issue,
    });
    if (!issue && variant && product) resolved.push({ variant, product, quantity: line.quantity, imageUrl });
  }
  return { resolved, results };
}

function shippableFrom(resolved: ResolvedLine[]) {
  return resolved.map((r) => ({
    fulfillmentProvider: r.product.fulfillmentProvider,
    printProviderId: r.product.printProviderId,
    quantity: r.quantity,
    lineSubtotalCents: multiplyCents(r.variant.priceCents, r.quantity),
  }));
}

export async function validateCart(items: CartLineInput[], country = 'US'): Promise<CartValidationResponse> {
  const lines = normalizeLines(items);
  const { resolved, results } = await resolveLines(lines);
  const subtotal = sumCents(results.map((r) => r.lineTotalCents));
  const shipping = resolved.length ? await quoteShipping(shippableFrom(resolved), country) : null;
  const availability = await checkoutAvailability();
  const valid = results.every((r) => r.available) && resolved.length > 0 && shipping !== null;
  return {
    lines: results,
    subtotalCents: subtotal,
    shipping: shipping ? stripInternal(shipping) : null,
    estimatedTotalCents: subtotal + (shipping?.amountCents ?? 0),
    currency: getConfig().currency,
    valid,
    checkoutAvailable: availability.available,
    checkoutUnavailableReason: availability.reason,
  };
}

function stripInternal(s: ShippingCalculation) {
  const { ruleId: _r, estimatedProviderCostCents: _e, deliveryEstimateDays: _d, ...pub } = s;
  return pub;
}

// ---------------------------------------------------------------------------
// Checkout creation
// ---------------------------------------------------------------------------

async function nextOrderNumber(mode: OrderMode, transaction: import('sequelize').Transaction): Promise<string> {
  const rows = await getSequelize().query<{ n: string }>(`SELECT nextval('order_number_seq') AS n`, { type: QueryTypes.SELECT, transaction });
  const prefix = mode === 'live' ? 'ISS' : mode === 'test' ? 'TEST' : 'MOCK';
  return `${prefix}-${rows[0]!.n}`;
}

function cleanTouch(t: AttributionInput['lastTouch']) {
  if (!t) return null;
  const s = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  let referrerHost: string | null = null;
  if (typeof t.referrer === 'string' && t.referrer) {
    try { referrerHost = new URL(t.referrer).hostname.slice(0, 255); } catch { referrerHost = null; }
  }
  const landingPath = s(t.landingPath, 500);
  const productMatch = landingPath ? /^\/products\/([a-z0-9-]+)/.exec(landingPath) : null;
  const collectionMatch = landingPath ? /^\/collections\/([a-z0-9-]+)/.exec(landingPath) : null;
  return {
    source: s(t.utmSource), medium: s(t.utmMedium), campaign: s(t.utmCampaign), content: s(t.utmContent), term: s(t.utmTerm),
    referrerHost, landingPath,
    landingProductSlug: productMatch?.[1] ?? null,
    landingCollectionSlug: collectionMatch?.[1] ?? null,
    clickIdType: ['gclid', 'fbclid', 'ttclid'].includes(String(t.clickIdType)) ? String(t.clickIdType) : null,
    touchedAt: t.at && !Number.isNaN(Date.parse(t.at)) ? new Date(t.at) : null,
  };
}

export interface CheckoutInput {
  items: CartLineInput[];
  idempotencyKey: string;
  attribution?: AttributionInput;
}

export async function createCheckout(input: CheckoutInput, ctx: { ip: string | null }): Promise<CheckoutResponse> {
  const config = getConfig();
  const availability = await checkoutAvailability();
  if (!availability.available) throw serviceUnavailable(availability.reason ?? 'Checkout is unavailable.', 'checkout_unavailable');
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(input.idempotencyKey ?? '')) throw badRequest('Invalid checkout request key.');

  const lines = normalizeLines(input.items);
  const { resolved, results } = await resolveLines(lines);
  const problems = results.filter((r) => !r.available);
  if (problems.length) throw unprocessable('Some items in your cart are unavailable. Please review your cart.', { lines: results }, 'cart_invalid');

  const country = config.payments.allowedCountries[0] ?? 'US';
  const shipping = await quoteShipping(shippableFrom(resolved), country);
  if (!shipping) throw serviceUnavailable('Shipping is not configured. Please contact us.', 'shipping_unavailable');

  const subtotal = sumCents(resolved.map((r) => multiplyCents(r.variant.priceCents, r.quantity)));
  const cartHash = sha256Hex(JSON.stringify({
    lines: resolved.map((r) => [r.variant.id, r.quantity, r.variant.priceCents]).sort(),
    shipping: shipping.amountCents,
    currency: config.currency,
  }));

  // Idempotency: the same key + same cart returns the same open Checkout Session.
  const existing = await Order.findOne({ where: { checkoutIdempotencyKey: input.idempotencyKey } });
  if (existing) return reuseExisting(existing, cartHash);

  const checkoutSettings = await getSetting('checkout');
  const expiresAt = new Date(Date.now() + Math.min(24 * 60, Math.max(30, checkoutSettings.checkoutSessionMinutes)) * 60_000);

  let order: Order;
  try {
    order = await getSequelize().transaction(async (transaction) => {
      const orderNumber = await nextOrderNumber(availability.mode, transaction);
      const estimatedProductionCost = sumCents(resolved.map((r) => (r.variant.estimatedCostCents ?? 0) * r.quantity));
      const created = await Order.create(
        {
          orderNumber,
          mode: availability.mode,
          customerId: null,
          email: null,
          customerName: null,
          phone: null,
          shippingAddress: null,
          currency: config.currency,
          subtotalCents: subtotal,
          discountCents: 0,
          shippingCents: shipping.amountCents,
          taxCents: 0,
          totalCents: subtotal + shipping.amountCents,
          estimatedProductionCostCents: estimatedProductionCost,
          actualProductionCostCents: null,
          estimatedFulfillmentShippingCents: shipping.estimatedProviderCostCents,
          actualFulfillmentShippingCents: null,
          actualFulfillmentTaxCents: null,
          processingFeeCents: null,
          fulfillmentHoldReason: null,
          fulfillmentAttention: null,
          checkoutIdempotencyKey: input.idempotencyKey,
          cartHash,
          checkoutSessionId: null,
          checkoutUrl: null,
          checkoutExpiresAt: expiresAt,
          paymentIntentId: null,
          paidAt: null,
          expiredAt: null,
          cancelledAt: null,
          trackingTokenHash: null,
          shippingQuote: { ...shipping },
          discountDetails: null,
          internalNotes: null,
        },
        { transaction },
      );
      await created.update({ trackingTokenHash: hashTrackingToken(deriveTrackingToken(created.id, 1)) }, { transaction });

      // Immutable snapshots of exactly what is being sold, including the fulfillment mapping.
      for (const r of resolved) {
        await OrderItem.create(
          {
            orderId: created.id,
            productId: r.product.id,
            variantId: r.variant.id,
            productName: r.product.name,
            productSlug: r.product.slug,
            sku: r.variant.sku,
            colorName: r.variant.colorName,
            size: r.variant.size,
            imageUrl: r.imageUrl,
            quantity: r.quantity,
            unitPriceCents: r.variant.priceCents,
            lineSubtotalCents: multiplyCents(r.variant.priceCents, r.quantity),
            estimatedUnitCostCents: r.variant.estimatedCostCents,
            actualUnitCostCents: null,
            actualShippingCostCents: null,
            fulfillmentProvider: r.product.fulfillmentProvider,
            printifyShopId: r.variant.printifyShopId,
            externalProductId: r.variant.externalProductId,
            externalVariantId: r.variant.externalVariantId,
            printProviderId: r.variant.printProviderId ?? r.product.printProviderId,
            externalLineItemId: null,
            providerLineStatus: null,
          },
          { transaction },
        );
      }

      const last = cleanTouch(input.attribution?.lastTouch);
      const first = cleanTouch(input.attribution?.firstTouch);
      if (last || first) {
        await MarketingAttribution.create(
          {
            orderId: created.id,
            sessionKey: typeof input.attribution?.sessionKey === 'string' ? input.attribution.sessionKey.slice(0, 64) : null,
            ...(last ?? first!),
            firstTouch: first ? { ...first } : null,
          },
          { transaction },
        );
      }
      await audit({ type: 'customer', ip: ctx.ip }, 'order.checkout_started', 'order', created.id, { orderNumber, mode: availability.mode, units: lines.reduce((s, l) => s + l.quantity, 0) }, transaction);
      return created;
    });
  } catch (err) {
    if (err instanceof UniqueConstraintError) {
      // A concurrent request with the same idempotency key won the race.
      const winner = await Order.findOne({ where: { checkoutIdempotencyKey: input.idempotencyKey } });
      if (winner) return reuseExisting(winner, cartHash);
    }
    throw err;
  }

  return createSessionForOrder(order, resolved, shipping, expiresAt, checkoutSettings);
}

async function reuseExisting(existing: Order, cartHash: string): Promise<CheckoutResponse> {
  if (existing.cartHash !== cartHash) {
    throw conflict('This checkout request key was already used for a different cart.', undefined, 'idempotency_key_reused');
  }
  if (PAID_STATES.has(existing.paymentStatus)) throw conflict('This order has already been paid.', { orderNumber: existing.orderNumber }, 'already_paid');
  const stillOpen = existing.paymentStatus === 'pending' && existing.checkoutUrl && existing.checkoutExpiresAt && existing.checkoutExpiresAt.getTime() > Date.now() + 2 * 60_000;
  if (stillOpen) return { orderNumber: existing.orderNumber, checkoutUrl: existing.checkoutUrl! };
  // Session creation may still be in progress for a concurrent identical request.
  if (existing.paymentStatus === 'pending' && !existing.checkoutUrl && Date.now() - existing.createdAt.getTime() < 30_000) {
    throw conflict('Checkout is already being prepared. Please try again in a moment.', undefined, 'checkout_in_progress');
  }
  throw conflict('This checkout has expired. Please start checkout again.', undefined, 'checkout_expired');
}

async function createSessionForOrder(
  order: Order,
  resolved: ResolvedLine[],
  shipping: ShippingCalculation,
  expiresAt: Date,
  checkoutSettings: Awaited<ReturnType<typeof getSetting<'checkout'>>>,
): Promise<CheckoutResponse> {
  const config = getConfig();
  const gateway = getPaymentGateway();
  try {
    const session = await gateway.createCheckoutSession({
      orderId: order.id,
      orderNumber: order.orderNumber,
      currency: order.currency,
      lines: resolved.map((r) => ({
        name: r.product.name,
        description: `${r.variant.colorName} / ${r.variant.size}`,
        unitAmountCents: r.variant.priceCents,
        quantity: r.quantity,
        imageUrl: r.imageUrl && r.imageUrl.startsWith('/') ? `${config.appUrl}${r.imageUrl}` : r.imageUrl,
        metadata: { variantId: r.variant.id, productId: r.product.id },
      })),
      shippingCents: shipping.amountCents,
      shippingLabel: shipping.label,
      deliveryEstimateDays: shipping.deliveryEstimateDays,
      allowedCountries: config.payments.allowedCountries,
      collectPhone: checkoutSettings.collectPhone,
      allowPromotionCodes: checkoutSettings.allowPromotionCodes,
      automaticTax: config.payments.stripeTaxEnabled,
      expiresAt,
      successUrl: `${config.appUrl}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${config.appUrl}/checkout/cancel?order=${encodeURIComponent(order.orderNumber)}`,
      idempotencyKey: `checkout-session:${order.id}`,
    });
    // The mock gateway cannot know the real session id placeholder; substitute it here.
    const url = session.url.replace('{CHECKOUT_SESSION_ID}', session.id);
    await order.update({ checkoutSessionId: session.id, checkoutUrl: url, checkoutExpiresAt: session.expiresAt });
    return { orderNumber: order.orderNumber, checkoutUrl: url };
  } catch (err) {
    logger.error('Failed to create checkout session', { orderId: order.id, error: errorMessage(err) });
    await order.update({ paymentStatus: 'failed', internalNotes: `Checkout session creation failed: ${errorMessage(err).slice(0, 500)}` });
    throw new AppError(502, 'payment_provider_error', 'We could not start checkout. Please try again in a moment.');
  }
}

// ---------------------------------------------------------------------------
// Success page retrieval
// ---------------------------------------------------------------------------

export async function getCheckoutStatus(sessionId: string): Promise<CheckoutStatusResponse> {
  if (!/^[A-Za-z0-9_-]{10,255}$/.test(sessionId)) throw notFound('Order not found.');
  const order = await Order.findOne({ where: { checkoutSessionId: sessionId }, include: [{ model: OrderItem, as: 'items' }] });
  // Session ids are unguessable; additionally limit how long this convenience view is available.
  if (!order || Date.now() - order.createdAt.getTime() > 7 * 24 * 60 * 60 * 1000) throw notFound('Order not found.');

  // Reconcile with Stripe if the webhook has not arrived yet. This uses Stripe's API (not client
  // input) and the same idempotent handler as the webhook, which remains the primary trigger.
  if (order.paymentStatus === 'pending' && getConfig().payments.mode === 'stripe') {
    try {
      const { reconcileCheckoutSession } = await import('./payment-events.service.js');
      await reconcileCheckoutSession(order);
      await order.reload({ include: [{ model: OrderItem, as: 'items' }] });
    } catch (err) {
      logger.warn('Success-page reconciliation failed (webhook will still process)', { error: errorMessage(err) });
    }
  }

  const paid = PAID_STATES.has(order.paymentStatus);
  const items = order.items ?? [];
  const masked = order.email ? order.email.replace(/^(.)(.*)(@.*)$/, (_m, a: string, b: string, c: string) => `${a}${'*'.repeat(Math.min(6, b.length))}${c}`) : null;
  return {
    orderNumber: order.orderNumber,
    paymentStatus: order.paymentStatus,
    maskedEmail: masked,
    currency: order.currency,
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    shippingCents: order.shippingCents,
    taxCents: order.taxCents,
    totalCents: order.totalCents,
    items: items.map((i) => ({
      productName: i.productName, productSlug: i.productSlug, color: i.colorName, size: i.size,
      quantity: i.quantity, unitPriceCents: i.unitPriceCents, lineTotalCents: i.lineSubtotalCents, imageUrl: i.imageUrl,
    })),
    trackingUrl: paid ? trackingUrlFor(order.id, order.trackingTokenVersion) : null,
    purchaseEvent: paid
      ? {
          eventId: order.orderNumber,
          valueCents: order.subtotalCents - order.discountCents,
          currency: order.currency,
          items: items.map((i) => ({ id: i.productSlug ?? i.productName, name: i.productName, variant: `${i.colorName} / ${i.size}`, priceCents: i.unitPriceCents, quantity: i.quantity })),
        }
      : null,
  };
}
