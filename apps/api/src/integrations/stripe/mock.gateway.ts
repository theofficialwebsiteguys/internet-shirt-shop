import { randomToken } from '../../utils/crypto.js';
import type {
  CheckoutSessionResult,
  CreateCheckoutSessionInput,
  CreateRefundInput,
  NormalizedRefund,
  NormalizedSession,
  PaymentEvent,
  PaymentFeeInfo,
  PaymentGateway,
} from './payment-gateway.js';
import type { ShippingAddress } from '../../database/models/index.js';

/**
 * MOCK payment gateway for local development (PAYMENTS_MODE=mock).
 * No money moves. The storefront's /checkout/mock page plays the role of Stripe Checkout and
 * the dev-only simulation endpoints synthesize events in the same normalized format as Stripe.
 * Session ids are prefixed `mock_cs_` so they can never be confused with Stripe ids.
 */
export class MockPaymentGateway implements PaymentGateway {
  readonly name = 'mock' as const;

  constructor(private readonly appUrl: string) {}

  async createCheckoutSession(input: CreateCheckoutSessionInput): Promise<CheckoutSessionResult> {
    const id = `mock_cs_${randomToken(24)}`;
    return { id, url: `${this.appUrl}/checkout/mock?session_id=${encodeURIComponent(id)}`, expiresAt: input.expiresAt };
  }

  async expireCheckoutSession(): Promise<void> {}

  async retrieveCheckoutSession(sessionId: string): Promise<NormalizedSession> {
    throw new Error(`Mock sessions are tracked locally (${sessionId}); use the order record.`);
  }

  async createRefund(input: CreateRefundInput): Promise<NormalizedRefund> {
    return {
      id: `mock_re_${randomToken(12)}`,
      paymentIntentId: input.paymentIntentId,
      chargeId: input.paymentIntentId.replace('mock_pi_', 'mock_ch_'),
      amountCents: input.amountCents,
      currency: 'USD',
      status: 'succeeded',
      reason: input.reason,
    };
  }

  async getPaymentFee(paymentIntentId: string): Promise<PaymentFeeInfo | null> {
    // Mock mode has no real processor fee. Returning null keeps fees "unknown" rather than fabricated.
    return { chargeId: paymentIntentId.replace('mock_pi_', 'mock_ch_'), feeCents: null, netCents: null, paymentMethodType: 'mock_card' };
  }
}

export interface MockCheckoutDetails {
  email: string;
  name: string;
  phone: string | null;
  address: Omit<ShippingAddress, 'name' | 'phone'>;
}

/** Builds a synthetic checkout event shaped exactly like a normalized Stripe event. */
export function buildMockCheckoutEvent(
  kind: 'checkout_completed' | 'async_payment_failed' | 'checkout_expired',
  sessionId: string,
  order: { id: string; currency: string; subtotalCents: number; shippingCents: number; totalCents: number },
  details: MockCheckoutDetails | null,
): PaymentEvent {
  const paid = kind === 'checkout_completed';
  return {
    eventId: `mock_evt_${randomToken(16)}`,
    type: kind === 'checkout_completed' ? 'checkout.session.completed' : kind === 'checkout_expired' ? 'checkout.session.expired' : 'checkout.session.async_payment_failed',
    provider: 'mock',
    livemode: false,
    createdAt: new Date(),
    kind,
    session: {
      id: sessionId,
      status: kind === 'checkout_expired' ? 'expired' : 'complete',
      paymentStatus: paid ? 'paid' : 'unpaid',
      orderId: order.id,
      paymentIntentId: paid || kind === 'async_payment_failed' ? `mock_pi_${sessionId.slice(8, 32)}` : null,
      livemode: false,
      currency: order.currency,
      amountSubtotalCents: order.subtotalCents,
      amountTotalCents: order.totalCents,
      amountDiscountCents: 0,
      amountShippingCents: order.shippingCents,
      amountTaxCents: 0,
      customer: { email: details?.email ?? null, name: details?.name ?? null, phone: details?.phone ?? null },
      shipping: details ? { ...details.address, name: details.name, phone: details.phone } : null,
    },
  };
}
