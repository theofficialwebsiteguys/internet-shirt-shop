import { MockProviderOrder, ProductVariant } from '../../../database/models/index.js';
import { normalizePrintifyOrder, type NormalizedProviderOrder } from '../../../integrations/printify/printify.mapper.js';
import type { PrintifyOrder } from '../../../integrations/printify/printify.types.js';
import { randomToken } from '../../../utils/crypto.js';
import { getSetting, patchSetting } from '../../settings/settings.service.js';
import { ProviderError, type FulfillmentProvider, type ProviderOrderInput } from './provider.js';
import { CANCELLABLE_PROVIDER_STATUSES } from './provider.js';

/**
 * MOCK fulfillment provider (FULFILLMENT_MODE=mock).
 *
 * Simulated orders are stored in `mock_provider_orders` using Printify's own order shape, so
 * the real normalization and reconciliation code paths are exercised. No real orders are ever
 * created. Ids are prefixed "mock_po_".
 */
export class MockFulfillmentProvider implements FulfillmentProvider {
  readonly name = 'mock' as const;
  readonly isReal = false;
  readonly shopId = 'mock';

  async findByReference(externalReference: string): Promise<NormalizedProviderOrder | null> {
    const row = await MockProviderOrder.findOne({ where: { externalReference } });
    return row ? normalizePrintifyOrder(row.state as unknown as PrintifyOrder) : null;
  }

  async createOrder(input: ProviderOrderInput): Promise<{ id: string; adoptedExisting: boolean }> {
    const existing = await MockProviderOrder.findOne({ where: { externalReference: input.externalReference } });
    if (existing) return { id: existing.id, adoptedExisting: true }; // mirrors Printify's 409 duplicate behaviour

    const settings = await getSetting('fulfillment', { fresh: true });
    const outcome = settings.mockNextSubmitOutcome;
    if (outcome !== 'success') await patchSetting('fulfillment', { mockNextSubmitOutcome: 'success' });
    if (outcome === 'reject') {
      throw new ProviderError('Simulated rejection: the mock provider refused this order (e.g. invalid address).', 'permanent');
    }

    const variants = await ProductVariant.findAll({ where: { externalVariantId: input.lineItems.map((l) => l.variantId) } });
    const costById = new Map(variants.map((v) => [v.externalVariantId, v.estimatedCostCents ?? 0]));
    const id = `mock_po_${randomToken(12)}`;
    const lineItems = input.lineItems.map((li) => ({
      id: `mock_li_${randomToken(8)}`,
      product_id: li.productId,
      variant_id: Number(li.variantId) || 0,
      quantity: li.quantity,
      cost: costById.get(li.variantId) ?? 0,
      shipping_cost: 0,
      status: 'on-hold',
      metadata: { external_id: li.orderItemId },
    }));
    const totalUnits = input.lineItems.reduce((s, li) => s + li.quantity, 0);
    const state: PrintifyOrder = {
      id,
      status: 'on-hold',
      line_items: lineItems,
      total_price: lineItems.reduce((s, li) => s + li.cost * li.quantity, 0),
      // Simulated provider shipping cost: $4.75 first item + $2.40 each additional (MOCK values).
      total_shipping: 475 + Math.max(0, totalUnits - 1) * 240,
      total_tax: 0,
      shipments: [],
      created_at: new Date().toISOString(),
      metadata: { shop_order_id: input.externalReference, shop_order_label: input.label, order_type: 'external' },
    };
    await MockProviderOrder.create({ id, externalReference: input.externalReference, state: state as unknown as Record<string, unknown> });

    if (outcome === 'timeout') {
      // The order WAS created, but the caller never learns the id: the classic ambiguous failure.
      throw new ProviderError('Simulated timeout: the mock provider did not respond (order may or may not exist).', 'ambiguous');
    }
    return { id, adoptedExisting: false };
  }

  private async load(orderId: string): Promise<MockProviderOrder> {
    const row = await MockProviderOrder.findByPk(orderId);
    if (!row) throw new ProviderError(`Mock order ${orderId} not found`, 'permanent');
    return row;
  }

  async getOrder(orderId: string): Promise<NormalizedProviderOrder> {
    const row = await this.load(orderId);
    return normalizePrintifyOrder(row.state as unknown as PrintifyOrder);
  }

  async sendToProduction(orderId: string): Promise<void> {
    await this.mutate(orderId, (o) => {
      if (o.status === 'on-hold' || o.status === 'pending') {
        o.status = 'sending-to-production';
        o.sent_to_production_at = new Date().toISOString();
        o.line_items.forEach((li) => (li.status = 'sending-to-production'));
      }
    });
  }

  async cancelOrder(orderId: string): Promise<NormalizedProviderOrder> {
    const row = await this.load(orderId);
    const state = row.state as unknown as PrintifyOrder;
    if (!CANCELLABLE_PROVIDER_STATUSES.has(state.status)) {
      throw new ProviderError(`Mock order is "${state.status}" and can no longer be cancelled.`, 'permanent');
    }
    await this.mutate(orderId, (o) => {
      o.status = 'canceled';
      o.line_items.forEach((li) => (li.status = 'canceled'));
    });
    return this.getOrder(orderId);
  }

  async estimateShippingCents(input: Pick<ProviderOrderInput, 'lineItems'>): Promise<number | null> {
    const units = input.lineItems.reduce((s, li) => s + li.quantity, 0);
    return units > 0 ? 475 + (units - 1) * 240 : 0;
  }

  async mutate(orderId: string, fn: (state: PrintifyOrder) => void): Promise<PrintifyOrder> {
    const row = await this.load(orderId);
    const state = structuredClone(row.state) as unknown as PrintifyOrder;
    fn(state);
    row.set('state', state as unknown as Record<string, unknown>);
    row.changed('state', true);
    await row.save();
    return state;
  }
}

export type MockSimulationAction = 'start_production' | 'ship_partial' | 'ship_all' | 'deliver' | 'has_issues' | 'unfulfillable' | 'provider_cancel';

/** Dev tools: advance a simulated order as Printify would. */
export async function simulateMockProviderEvent(provider: MockFulfillmentProvider, orderId: string, action: MockSimulationAction): Promise<PrintifyOrder> {
  return provider.mutate(orderId, (o) => {
    const now = new Date().toISOString();
    const shippedIds = new Set((o.shipments ?? []).flatMap((s) => s.line_item_ids ?? []));
    const unshipped = o.line_items.filter((li) => !shippedIds.has(li.id!) && li.status !== 'canceled');
    const ship = (items: typeof o.line_items) => {
      if (!items.length) return;
      o.shipments = o.shipments ?? [];
      const number = `MOCK${Math.floor(Math.random() * 1e12).toString().padStart(12, '0')}`;
      o.shipments.push({
        carrier: 'usps',
        number,
        // example.com is reserved for documentation: clearly not a real carrier link.
        url: `https://example.com/mock-tracking/${number}`,
        delivered_at: null,
        line_item_ids: items.map((li) => li.id!),
      });
      items.forEach((li) => { li.status = 'fulfilled'; li.fulfilled_at = now; });
    };
    switch (action) {
      case 'start_production':
        if (!o.sent_to_production_at) o.sent_to_production_at = now;
        o.status = 'in-production';
        o.line_items.forEach((li) => { if (li.status !== 'canceled') li.status = 'in-production'; });
        break;
      case 'ship_partial':
        ship(unshipped.slice(0, Math.max(1, Math.floor(unshipped.length / 2))));
        o.status = o.line_items.every((li) => li.status === 'fulfilled' || li.status === 'canceled') ? 'fulfilled' : 'partially-fulfilled';
        break;
      case 'ship_all':
        ship(unshipped);
        o.status = 'fulfilled';
        o.fulfilled_at = now;
        break;
      case 'deliver':
        (o.shipments ?? []).forEach((s) => { s.delivered_at = s.delivered_at ?? now; });
        break;
      case 'has_issues':
        o.status = 'has-issues';
        break;
      case 'unfulfillable':
        o.status = 'unfulfillable';
        break;
      case 'provider_cancel':
        o.status = 'canceled';
        o.line_items.forEach((li) => (li.status = 'canceled'));
        break;
    }
  });
}
