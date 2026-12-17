import type { FulfillmentStatus, ImageView } from '@iss/shared-types';
import { sizeRank } from '../../modules/settings/settings.defaults.js';
import { hmacSha256Hex, safeEqual } from '../../utils/crypto.js';
import type { PrintifyOrder, PrintifyProduct } from './printify.types.js';

// ---------------------------------------------------------------------------
// Catalog mapping
// ---------------------------------------------------------------------------

export interface MappedVariant {
  externalVariantId: string;
  colorName: string;
  colorHex: string | null;
  size: string;
  sizeRank: number;
  sku: string | null;
  costCents: number | null;
  providerPriceCents: number | null;
  isEnabled: boolean;
  isAvailable: boolean;
  weightGrams: number | null;
}

export interface MappedImage {
  src: string;
  externalKey: string;
  view: ImageView;
  externalVariantIds: string[];
  colorName: string | null;
  isDefault: boolean;
  position: number;
}

export interface MappedProduct {
  externalProductId: string;
  title: string;
  description: string | null;
  blueprintId: number;
  printProviderId: number;
  updatedAt: Date | null;
  variants: MappedVariant[];
  images: MappedImage[];
  warnings: string[];
}

function normalizeHex(hex: string | undefined): string | null {
  if (!hex) return null;
  const h = hex.trim();
  return /^#[0-9a-f]{6}$/i.test(h) ? h.toUpperCase() : null;
}

function imageView(position: string): ImageView {
  const p = position.toLowerCase();
  if (p === 'front') return 'front';
  if (p === 'back') return 'back';
  return 'other';
}

/**
 * Converts a Printify product into local catalog rows. Variants are keyed by their Printify
 * variant id (never by display name). Color and size are resolved from the option-value ids
 * in `variant.options`, using the option `type` ("color"/"size") rather than array position.
 */
export function mapPrintifyProduct(product: PrintifyProduct, opts: { enabledOnly?: boolean } = {}): MappedProduct {
  const warnings: string[] = [];
  const colorOption = product.options.find((o) => o.type === 'color') ?? product.options.find((o) => /colou?r/i.test(o.name));
  const sizeOption = product.options.find((o) => o.type === 'size') ?? product.options.find((o) => /size/i.test(o.name));
  if (!colorOption) warnings.push('Product has no color option; variants use "Default" as the color.');
  if (!sizeOption) warnings.push('Product has no size option; variants use "One Size".');

  const colorById = new Map((colorOption?.values ?? []).map((v) => [v.id, v]));
  const sizeById = new Map((sizeOption?.values ?? []).map((v) => [v.id, v]));

  const variants: MappedVariant[] = [];
  for (const v of product.variants) {
    if (opts.enabledOnly && !v.is_enabled) continue;
    const color = v.options.map((id) => colorById.get(id)).find(Boolean);
    const size = v.options.map((id) => sizeById.get(id)).find(Boolean);
    if ((colorOption && !color) || (sizeOption && !size)) {
      warnings.push(`Variant ${v.id} ("${v.title}") could not be matched to color/size option values; skipped.`);
      continue;
    }
    const sizeTitle = size?.title ?? 'One Size';
    variants.push({
      externalVariantId: String(v.id),
      colorName: color?.title ?? 'Default',
      colorHex: normalizeHex(color?.colors?.[0]),
      size: sizeTitle,
      sizeRank: sizeRank(sizeTitle),
      sku: v.sku ?? null,
      costCents: Number.isInteger(v.cost) ? v.cost : null,
      providerPriceCents: Number.isInteger(v.price) ? v.price : null,
      isEnabled: Boolean(v.is_enabled),
      isAvailable: v.is_available !== false,
      weightGrams: Number.isInteger(v.grams) ? (v.grams as number) : null,
    });
  }

  const variantColor = new Map(variants.map((v) => [v.externalVariantId, v.colorName]));
  const enabledIds = new Set(variants.filter((v) => v.isEnabled).map((v) => v.externalVariantId));
  const images: MappedImage[] = [];
  product.images.forEach((img, index) => {
    const ids = img.variant_ids.map(String);
    const relevant = ids.filter((id) => enabledIds.has(id));
    if (ids.length > 0 && relevant.length === 0) return; // mockup only for disabled variants
    const colors = new Set(relevant.map((id) => variantColor.get(id)).filter(Boolean));
    images.push({
      src: img.src,
      externalKey: externalImageKey(img.src),
      view: imageView(img.position),
      externalVariantIds: relevant,
      colorName: colors.size === 1 ? [...colors][0]! : null,
      isDefault: Boolean(img.is_default),
      position: index,
    });
  });

  return {
    externalProductId: product.id,
    title: product.title,
    description: product.description ?? null,
    blueprintId: product.blueprint_id,
    printProviderId: product.print_provider_id,
    updatedAt: product.updated_at ? new Date(product.updated_at.replace(' ', 'T')) : null,
    variants,
    images,
    warnings,
  };
}

/** Stable key for a mockup image (URL without query string), truncated to the column size. */
export function externalImageKey(src: string): string {
  const withoutQuery = src.split('?')[0] ?? src;
  return withoutQuery.length > 128 ? withoutQuery.slice(-128) : withoutQuery;
}

// ---------------------------------------------------------------------------
// Order status mapping
// ---------------------------------------------------------------------------

export interface NormalizedProviderOrder {
  id: string;
  externalReference: string | null;
  providerStatus: string;
  status: FulfillmentStatus;
  attention: string | null;
  totalCostCents: number | null;
  totalShippingCents: number | null;
  totalTaxCents: number | null;
  sentToProductionAt: Date | null;
  lineItems: Array<{
    id: string | null;
    externalLineId: string | null;
    productId: string;
    variantId: string;
    quantity: number;
    costCents: number | null;
    shippingCostCents: number | null;
    status: string | null;
  }>;
  shipments: Array<{
    carrier: string | null;
    trackingNumber: string | null;
    trackingUrl: string | null;
    deliveredAt: Date | null;
    lineItemIds: string[];
  }>;
}

const STATUS_MAP: Record<string, FulfillmentStatus> = {
  pending: 'awaiting_approval',
  'on-hold': 'awaiting_approval',
  'payment-not-received': 'awaiting_approval',
  'cost-calculation': 'awaiting_approval',
  'sending-to-production': 'submitted',
  sending_to_production_delegate: 'submitted',
  sending_to_production_delegate_sync: 'submitted',
  'in-production': 'in_production',
  'partially-fulfilled': 'partially_shipped',
  fulfilled: 'shipped',
  canceled: 'cancelled',
  unfulfillable: 'failed',
};

/** Statuses that need the owner's attention but are not terminal. */
const ATTENTION: Record<string, string> = {
  'has-issues': 'Printify reports an issue with this order. Review it in the Printify dashboard.',
  'payment-not-received': 'Printify could not charge the merchant payment method. Check billing in Printify.',
  'source-check-failed': 'Printify source check failed. Review the order in the Printify dashboard.',
  unfulfillable: 'Printify marked this order unfulfillable.',
};

export function mapPrintifyStatus(status: string, previous: FulfillmentStatus = 'submitted'): { status: FulfillmentStatus; attention: string | null } {
  const mapped = STATUS_MAP[status];
  const attention = ATTENTION[status] ?? null;
  if (mapped) return { status: mapped, attention };
  // Unknown or issue statuses keep the last known progress state.
  return { status: previous, attention: attention ?? `Unrecognized Printify status "${status}".` };
}

export function normalizePrintifyOrder(order: PrintifyOrder, previous?: FulfillmentStatus): NormalizedProviderOrder {
  const { status, attention } = mapPrintifyStatus(order.status, previous);
  const shipments = (order.shipments ?? []).map((s) => ({
    carrier: s.carrier ?? null,
    trackingNumber: s.number ?? null,
    trackingUrl: s.url ?? null,
    deliveredAt: s.delivered_at ? new Date(s.delivered_at.replace(' ', 'T')) : null,
    lineItemIds: (s.line_item_ids ?? []).map(String),
  }));
  let finalStatus = status;
  if (status === 'shipped' && shipments.length > 0 && shipments.every((s) => s.deliveredAt)) finalStatus = 'delivered';
  return {
    id: order.id,
    externalReference: order.metadata?.shop_order_id !== undefined ? String(order.metadata.shop_order_id) : null,
    providerStatus: order.status,
    status: finalStatus,
    attention,
    totalCostCents: Number.isInteger(order.total_price) ? order.total_price! : null,
    totalShippingCents: Number.isInteger(order.total_shipping) ? order.total_shipping! : null,
    totalTaxCents: Number.isInteger(order.total_tax) ? order.total_tax! : null,
    sentToProductionAt: order.sent_to_production_at ? new Date(order.sent_to_production_at.replace(' ', 'T')) : null,
    lineItems: order.line_items.map((li) => ({
      id: li.id ?? null,
      externalLineId: li.metadata?.external_id ?? null,
      productId: li.product_id,
      variantId: String(li.variant_id),
      quantity: li.quantity,
      costCents: Number.isInteger(li.cost) ? li.cost! : null,
      shippingCostCents: Number.isInteger(li.shipping_cost) ? li.shipping_cost! : null,
      status: li.status ?? null,
    })),
    shipments,
  };
}

// ---------------------------------------------------------------------------
// Webhook signature (X-Pfy-Signature: sha256=<hex HMAC-SHA256 of raw body>)
// ---------------------------------------------------------------------------

export function verifyPrintifySignature(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!header || !secret) return false;
  const expected = `sha256=${hmacSha256Hex(secret, rawBody)}`;
  return safeEqual(header.trim().toLowerCase(), expected);
}
