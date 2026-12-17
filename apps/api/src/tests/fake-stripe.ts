import Stripe from 'stripe';
import type { Order } from '../database/models/index.js';
import type {
  CheckoutSessionResult,
  CreateCheckoutSessionInput,
  CreateRefundInput,
  NormalizedRefund,
  NormalizedSession,
  PaymentFeeInfo,
} from '../integrations/stripe/payment-gateway.js';
import { StripeGateway } from '../integrations/stripe/stripe.gateway.js';
import { randomToken } from '../utils/crypto.js';

export const TEST_WEBHOOK_SECRET = 'whsec_test_only_not_a_real_secret_000000';
export const TEST_STRIPE_KEY = 'sk_test_only_not_a_real_key_000000000000';

/** Stripe-mode test configuration (test keys only; no request ever leaves the process). */
export const STRIPE_TEST_ENV = { PAYMENTS_MODE: 'stripe', STRIPE_SECRET_KEY: TEST_STRIPE_KEY, STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET };

/**
 * StripeGateway whose network calls are replaced by in-memory fakes. Webhook signature
 * verification (constructEvent) is the real Stripe SDK implementation.
 */
export class FakeStripeGateway extends StripeGateway {
  readonly created: CreateCheckoutSessionInput[] = [];
  readonly refunds: CreateRefundInput[] = [];
  readonly sessions = new Map<string, NormalizedSession>();

  constructor() {
    super(TEST_STRIPE_KEY, TEST_WEBHOOK_SECRET);
  }

  override async createCheckoutSession(input: CreateCheckoutSessionInput): Promise<CheckoutSessionResult> {
    this.created.push(input);
    const id = `cs_test_${randomToken(18).replace(/[-_]/g, 'x')}`;
    return { id, url: `https://checkout.stripe.com/c/pay/${id}`, expiresAt: input.expiresAt };
  }

  override async expireCheckoutSession(): Promise<void> {}

  override async retrieveCheckoutSession(sessionId: string): Promise<NormalizedSession> {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`fake session ${sessionId} not found`);
    return s;
  }

  override async createRefund(input: CreateRefundInput): Promise<NormalizedRefund> {
    this.refunds.push(input);
    return { id: `re_test_${randomToken(10).replace(/[-_]/g, 'x')}`, paymentIntentId: input.paymentIntentId, chargeId: 'ch_test_1', amountCents: input.amountCents, currency: 'USD', status: 'succeeded', reason: input.reason };
  }

  override async getPaymentFee(): Promise<PaymentFeeInfo | null> {
    return { chargeId: 'ch_test_1', feeCents: null, netCents: null, paymentMethodType: 'card' };
  }
}

const stripe = new Stripe(TEST_STRIPE_KEY);

export function signStripePayload(payload: string, secret = TEST_WEBHOOK_SECRET): string {
  return stripe.webhooks.generateTestHeaderString({ payload, secret });
}

let seq = 0;
export function stripeEvent(type: string, object: Record<string, unknown>, livemode = false): string {
  seq++;
  return JSON.stringify({
    id: `evt_test_${Date.now()}_${seq}`,
    object: 'event',
    api_version: '2026-11-18.endive',
    created: Math.floor(Date.now() / 1000),
    livemode,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object },
  });
}

/** A checkout.session object as Stripe sends it for the given order. */
export function checkoutSessionObject(order: Order, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: order.checkoutSessionId,
    object: 'checkout.session',
    status: 'complete',
    payment_status: 'paid',
    mode: 'payment',
    livemode: false,
    currency: order.currency.toLowerCase(),
    client_reference_id: order.id,
    metadata: { orderId: order.id, orderNumber: order.orderNumber },
    payment_intent: `pi_test_${order.orderNumber.replace(/\W/g, '')}`,
    amount_subtotal: order.subtotalCents,
    amount_total: order.subtotalCents + order.shippingCents,
    total_details: { amount_discount: 0, amount_shipping: order.shippingCents, amount_tax: 0 },
    customer_details: { email: 'stripe.buyer@example.test', name: 'Stripe Buyer', phone: '+15555550100' },
    collected_information: {
      shipping_details: { name: 'Stripe Buyer', address: { line1: '1 Test Way', line2: null, city: 'Austin', state: 'TX', postal_code: '73301', country: 'US' } },
    },
    ...overrides,
  };
}

export function chargeObject(paymentIntentId: string, amount: number, refunded: number, refunds: Array<{ id: string; amount: number }>): Record<string, unknown> {
  return {
    id: 'ch_test_1',
    object: 'charge',
    payment_intent: paymentIntentId,
    amount,
    amount_refunded: refunded,
    currency: 'usd',
    refunds: { object: 'list', data: refunds.map((r) => ({ id: r.id, object: 'refund', amount: r.amount, currency: 'usd', payment_intent: paymentIntentId, charge: 'ch_test_1', status: 'succeeded', reason: null })) },
  };
}
