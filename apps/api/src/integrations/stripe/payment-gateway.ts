import type { ShippingAddress } from '../../database/models/index.js';

/**
 * Provider-neutral payment interface. The Stripe and mock gateways both produce
 * `PaymentEvent`s, and both are processed by the same handler
 * (modules/payments/payment-events.service.ts), so the mock flow exercises the real logic.
 */

export interface CheckoutLineInput {
  name: string;
  description: string;
  unitAmountCents: number;
  quantity: number;
  imageUrl: string | null;
  metadata: Record<string, string>;
}

export interface CreateCheckoutSessionInput {
  orderId: string;
  orderNumber: string;
  currency: string;
  lines: CheckoutLineInput[];
  shippingCents: number;
  shippingLabel: string;
  deliveryEstimateDays: { min: number; max: number } | null;
  allowedCountries: string[];
  collectPhone: boolean;
  allowPromotionCodes: boolean;
  automaticTax: boolean;
  expiresAt: Date;
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
}

export interface CheckoutSessionResult {
  id: string;
  url: string;
  expiresAt: Date;
}

export interface NormalizedSession {
  id: string;
  status: 'open' | 'complete' | 'expired' | null;
  paymentStatus: 'paid' | 'unpaid' | 'no_payment_required';
  orderId: string | null;
  paymentIntentId: string | null;
  livemode: boolean;
  currency: string;
  amountSubtotalCents: number | null;
  amountTotalCents: number | null;
  amountDiscountCents: number;
  amountShippingCents: number;
  amountTaxCents: number;
  customer: { email: string | null; name: string | null; phone: string | null };
  shipping: ShippingAddress | null;
}

export interface NormalizedCharge {
  id: string;
  paymentIntentId: string | null;
  amountCents: number;
  amountRefundedCents: number;
  currency: string;
  refunds: NormalizedRefund[];
}

export interface NormalizedRefund {
  id: string;
  paymentIntentId: string | null;
  chargeId: string | null;
  amountCents: number;
  currency: string;
  status: 'pending' | 'succeeded' | 'failed' | 'canceled' | 'requires_action';
  reason: string | null;
}

export interface NormalizedDispute {
  id: string;
  paymentIntentId: string | null;
  chargeId: string | null;
  status: string;
  amountCents: number;
}

interface EventBase {
  eventId: string;
  type: string;
  provider: 'stripe' | 'mock';
  livemode: boolean;
  createdAt: Date;
}

export type PaymentEvent =
  | (EventBase & { kind: 'checkout_completed' | 'async_payment_succeeded' | 'async_payment_failed' | 'checkout_expired'; session: NormalizedSession })
  | (EventBase & { kind: 'charge_refunded'; charge: NormalizedCharge })
  | (EventBase & { kind: 'refund_updated'; refund: NormalizedRefund })
  | (EventBase & { kind: 'dispute_created' | 'dispute_closed'; dispute: NormalizedDispute })
  | (EventBase & { kind: 'ignored' });

export interface CreateRefundInput {
  paymentIntentId: string;
  amountCents: number;
  reason: 'requested_by_customer' | 'duplicate' | 'fraudulent' | null;
  idempotencyKey: string;
  metadata: Record<string, string>;
}

export interface PaymentFeeInfo {
  chargeId: string | null;
  feeCents: number | null;
  netCents: number | null;
  paymentMethodType: string | null;
}

export interface PaymentGateway {
  readonly name: 'stripe' | 'mock';
  createCheckoutSession(input: CreateCheckoutSessionInput): Promise<CheckoutSessionResult>;
  expireCheckoutSession(sessionId: string): Promise<void>;
  retrieveCheckoutSession(sessionId: string): Promise<NormalizedSession>;
  createRefund(input: CreateRefundInput): Promise<NormalizedRefund>;
  getPaymentFee(paymentIntentId: string): Promise<PaymentFeeInfo | null>;
}
