import { PrintifyApiError, type PrintifyClient } from '../../../integrations/printify/printify.client.js';
import { normalizePrintifyOrder, type NormalizedProviderOrder } from '../../../integrations/printify/printify.mapper.js';
import type { PrintifyAddress } from '../../../integrations/printify/printify.types.js';
import { ProviderError, type FulfillmentProvider, type ProviderAddress, type ProviderOrderInput } from './provider.js';

function toPrintifyAddress(a: ProviderAddress): PrintifyAddress {
  return {
    first_name: a.firstName,
    last_name: a.lastName,
    email: a.email,
    ...(a.phone ? { phone: a.phone } : {}),
    country: a.country,
    region: a.region,
    address1: a.address1,
    ...(a.address2 ? { address2: a.address2 } : {}),
    city: a.city,
    zip: a.zip,
  };
}

/** Real Printify fulfillment for the configured shop. Every call here may cost money. */
export class PrintifyFulfillmentProvider implements FulfillmentProvider {
  readonly name = 'printify' as const;
  readonly isReal = true;

  constructor(private readonly client: PrintifyClient, readonly shopId: string) {}

  async findByReference(externalReference: string): Promise<NormalizedProviderOrder | null> {
    const order = await this.client.findOrderByExternalId(this.shopId, externalReference);
    return order ? normalizePrintifyOrder(order) : null;
  }

  async createOrder(input: ProviderOrderInput): Promise<{ id: string; adoptedExisting: boolean }> {
    try {
      const res = await this.client.createOrder(this.shopId, {
        external_id: input.externalReference,
        label: input.label,
        line_items: input.lineItems.map((li) => ({
          product_id: li.productId,
          variant_id: Number(li.variantId),
          quantity: li.quantity,
          external_id: li.orderItemId,
        })),
        shipping_method: 1, // standard
        send_shipping_notification: input.sendShippingNotification,
        address_to: toPrintifyAddress(input.address),
      });
      return { id: res.id, adoptedExisting: false };
    } catch (err) {
      if (err instanceof PrintifyApiError) {
        // Documented duplicate external_id: 409, code 8503, body includes the existing order.
        if (err.status === 409) {
          const body = err.body as { order?: { id?: string } } | null;
          const existingId = body?.order?.id ?? null;
          if (existingId) return { id: existingId, adoptedExisting: true };
          throw new ProviderError(`Printify reported a duplicate order: ${err.message}`, 'ambiguous');
        }
        if (err.ambiguous || err.status === null) throw new ProviderError(err.message, 'ambiguous');
        if (err.status === 429) throw new ProviderError(err.message, 'retryable');
        if (err.status >= 500) throw new ProviderError(err.message, 'ambiguous');
        throw new ProviderError(err.message, 'permanent');
      }
      throw new ProviderError(err instanceof Error ? err.message : String(err), 'ambiguous');
    }
  }

  async getOrder(orderId: string): Promise<NormalizedProviderOrder> {
    return normalizePrintifyOrder(await this.client.getOrder(this.shopId, orderId));
  }

  async sendToProduction(orderId: string): Promise<void> {
    try {
      await this.client.sendToProduction(this.shopId, orderId);
    } catch (err) {
      if (err instanceof PrintifyApiError && !err.ambiguous && err.status !== null && err.status < 500) {
        throw new ProviderError(err.message, err.status === 429 ? 'retryable' : 'permanent');
      }
      throw new ProviderError(err instanceof Error ? err.message : String(err), 'ambiguous');
    }
  }

  async cancelOrder(orderId: string): Promise<NormalizedProviderOrder> {
    try {
      return normalizePrintifyOrder(await this.client.cancelOrder(this.shopId, orderId));
    } catch (err) {
      throw new ProviderError(err instanceof Error ? err.message : String(err), err instanceof PrintifyApiError && err.ambiguous ? 'ambiguous' : 'permanent');
    }
  }

  async estimateShippingCents(input: Pick<ProviderOrderInput, 'lineItems' | 'address'>): Promise<number | null> {
    const quote = await this.client.calculateShipping(this.shopId, {
      line_items: input.lineItems.map((li) => ({ product_id: li.productId, variant_id: Number(li.variantId), quantity: li.quantity })),
      address_to: toPrintifyAddress(input.address),
    });
    return Number.isInteger(quote.standard) ? quote.standard! : null;
  }
}
