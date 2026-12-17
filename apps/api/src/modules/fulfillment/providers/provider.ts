import type { NormalizedProviderOrder } from '../../../integrations/printify/printify.mapper.js';

export interface ProviderAddress {
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  country: string;
  region: string;
  address1: string;
  address2: string | null;
  city: string;
  zip: string;
}

export interface ProviderOrderInput {
  externalReference: string;
  label: string;
  lineItems: Array<{ orderItemId: string; productId: string; variantId: string; quantity: number }>;
  address: ProviderAddress;
  sendShippingNotification: boolean;
}

/**
 * Classifies provider failures so the fulfillment worker never blindly retries a request that
 * may already have created a chargeable order.
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly kind: 'ambiguous' | 'retryable' | 'permanent',
    public readonly existingOrderId: string | null = null,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface FulfillmentProvider {
  readonly name: 'printify' | 'mock';
  /** True when the provider manufactures real products and charges the merchant. */
  readonly isReal: boolean;
  readonly shopId: string | null;
  findByReference(externalReference: string): Promise<NormalizedProviderOrder | null>;
  createOrder(input: ProviderOrderInput): Promise<{ id: string; adoptedExisting: boolean }>;
  getOrder(orderId: string): Promise<NormalizedProviderOrder>;
  sendToProduction(orderId: string): Promise<void>;
  cancelOrder(orderId: string): Promise<NormalizedProviderOrder>;
  estimateShippingCents(input: Pick<ProviderOrderInput, 'lineItems' | 'address'>): Promise<number | null>;
}

/** Printify cancels only before production. */
export const CANCELLABLE_PROVIDER_STATUSES = new Set(['on-hold', 'payment-not-received', 'pending']);
