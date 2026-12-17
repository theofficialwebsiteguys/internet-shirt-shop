import Stripe from 'stripe';
import type { ShippingAddress } from '../../database/models/index.js';
import type {
  CheckoutSessionResult,
  CreateCheckoutSessionInput,
  CreateRefundInput,
  NormalizedCharge,
  NormalizedDispute,
  NormalizedRefund,
  NormalizedSession,
  PaymentEvent,
  PaymentFeeInfo,
  PaymentGateway,
} from './payment-gateway.js';

/**
 * Stripe-hosted Checkout. The SDK pins its own API version (2026-11-18.endive for stripe@23.3.0);
 * upgrade the SDK deliberately and re-run the payment tests when changing versions.
 */
export class StripeGateway implements PaymentGateway {
  readonly name = 'stripe' as const;
  readonly stripe: Stripe;

  constructor(secretKey: string, private readonly webhookSecret: string | null, stripeInstance?: Stripe) {
    this.stripe = stripeInstance ?? new Stripe(secretKey, {
      maxNetworkRetries: 2,
      timeout: 20_000,
      appInfo: { name: 'InternetShirtShop', version: '0.1.0' },
    });
  }

  async createCheckoutSession(input: CreateCheckoutSessionInput): Promise<CheckoutSessionResult> {
    const params: Stripe.Checkout.SessionCreateParams = {
      mode: 'payment',
      // Card only: an immediate payment method, so fulfillment never waits on delayed settlement.
      // Wallets such as Apple Pay / Google Pay are card-based and appear when enabled in the Dashboard.
      allowed_payment_method_types: ['card'],
      client_reference_id: input.orderId,
      metadata: { orderId: input.orderId, orderNumber: input.orderNumber },
      payment_intent_data: { metadata: { orderId: input.orderId, orderNumber: input.orderNumber } },
      line_items: input.lines.map((l) => ({
        quantity: l.quantity,
        price_data: {
          currency: input.currency.toLowerCase(),
          unit_amount: l.unitAmountCents,
          product_data: {
            name: l.name,
            description: l.description,
            images: l.imageUrl && /^https:\/\//.test(l.imageUrl) ? [l.imageUrl] : undefined,
            metadata: l.metadata,
          },
        },
      })),
      shipping_address_collection: {
        allowed_countries: input.allowedCountries as Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry[],
      },
      shipping_options: [
        {
          shipping_rate_data: {
            type: 'fixed_amount',
            display_name: input.shippingLabel.slice(0, 100),
            fixed_amount: { amount: input.shippingCents, currency: input.currency.toLowerCase() },
            ...(input.deliveryEstimateDays
              ? {
                  delivery_estimate: {
                    minimum: { unit: 'business_day', value: input.deliveryEstimateDays.min },
                    maximum: { unit: 'business_day', value: input.deliveryEstimateDays.max },
                  },
                }
              : {}),
          },
        },
      ],
      phone_number_collection: { enabled: input.collectPhone },
      customer_creation: 'if_required',
      allow_promotion_codes: input.allowPromotionCodes || undefined,
      automatic_tax: { enabled: input.automaticTax },
      expires_at: Math.floor(input.expiresAt.getTime() / 1000),
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
    };
    const session = await this.stripe.checkout.sessions.create(params, { idempotencyKey: input.idempotencyKey });
    if (!session.url) throw new Error('Stripe did not return a Checkout URL.');
    return { id: session.id, url: session.url, expiresAt: new Date(session.expires_at * 1000) };
  }

  async expireCheckoutSession(sessionId: string): Promise<void> {
    try {
      await this.stripe.checkout.sessions.expire(sessionId);
    } catch (err) {
      // Already completed or expired sessions cannot be expired; that's fine.
      if (!(err instanceof Stripe.errors.StripeInvalidRequestError)) throw err;
    }
  }

  async retrieveCheckoutSession(sessionId: string): Promise<NormalizedSession> {
    const session = await this.stripe.checkout.sessions.retrieve(sessionId);
    return normalizeSession(session);
  }

  async createRefund(input: CreateRefundInput): Promise<NormalizedRefund> {
    const refund = await this.stripe.refunds.create(
      {
        payment_intent: input.paymentIntentId,
        amount: input.amountCents,
        reason: input.reason ?? undefined,
        metadata: input.metadata,
      },
      { idempotencyKey: input.idempotencyKey },
    );
    return normalizeRefund(refund);
  }

  async getPaymentFee(paymentIntentId: string): Promise<PaymentFeeInfo | null> {
    const pi = await this.stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge.balance_transaction'] });
    const charge = typeof pi.latest_charge === 'object' ? pi.latest_charge : null;
    if (!charge) return null;
    const bt = typeof charge.balance_transaction === 'object' ? charge.balance_transaction : null;
    return {
      chargeId: charge.id,
      feeCents: bt ? bt.fee : null,
      netCents: bt ? bt.net : null,
      paymentMethodType: charge.payment_method_details?.type ?? null,
    };
  }

  /** Verifies the Stripe-Signature header against the RAW request body. Throws on failure. */
  constructEvent(rawBody: Buffer, signature: string | undefined): PaymentEvent {
    if (!this.webhookSecret) throw new Error('STRIPE_WEBHOOK_SECRET is not configured.');
    if (!signature) throw new Error('Missing Stripe-Signature header.');
    const event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    return normalizeStripeEvent(event);
  }
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value : value.id;
}

export function normalizeSession(s: Stripe.Checkout.Session): NormalizedSession {
  const shipping = s.collected_information?.shipping_details ?? null;
  const address: ShippingAddress | null = shipping
    ? {
        name: shipping.name ?? s.customer_details?.name ?? null,
        line1: shipping.address?.line1 ?? null,
        line2: shipping.address?.line2 ?? null,
        city: shipping.address?.city ?? null,
        state: shipping.address?.state ?? null,
        postalCode: shipping.address?.postal_code ?? null,
        country: shipping.address?.country ?? null,
        phone: s.customer_details?.phone ?? null,
      }
    : null;
  return {
    id: s.id,
    status: (s.status ?? null) as NormalizedSession['status'],
    paymentStatus: s.payment_status as NormalizedSession['paymentStatus'],
    orderId: s.metadata?.['orderId'] ?? s.client_reference_id ?? null,
    paymentIntentId: idOf(s.payment_intent as string | { id: string } | null),
    livemode: s.livemode,
    currency: (s.currency ?? 'usd').toUpperCase(),
    amountSubtotalCents: s.amount_subtotal ?? null,
    amountTotalCents: s.amount_total ?? null,
    amountDiscountCents: s.total_details?.amount_discount ?? 0,
    amountShippingCents: s.total_details?.amount_shipping ?? 0,
    amountTaxCents: s.total_details?.amount_tax ?? 0,
    customer: {
      email: s.customer_details?.email ?? null,
      name: s.customer_details?.name ?? null,
      phone: s.customer_details?.phone ?? null,
    },
    shipping: address,
  };
}

function normalizeRefund(r: Stripe.Refund): NormalizedRefund {
  const status = (r.status ?? 'pending') as NormalizedRefund['status'];
  return {
    id: r.id,
    paymentIntentId: idOf(r.payment_intent as string | { id: string } | null),
    chargeId: idOf(r.charge as string | { id: string } | null),
    amountCents: r.amount,
    currency: r.currency.toUpperCase(),
    status: ['pending', 'succeeded', 'failed', 'canceled', 'requires_action'].includes(status) ? status : 'pending',
    reason: r.reason ?? null,
  };
}

function normalizeCharge(c: Stripe.Charge): NormalizedCharge {
  return {
    id: c.id,
    paymentIntentId: idOf(c.payment_intent as string | { id: string } | null),
    amountCents: c.amount,
    amountRefundedCents: c.amount_refunded,
    currency: c.currency.toUpperCase(),
    refunds: (c.refunds?.data ?? []).map(normalizeRefund),
  };
}

function normalizeDispute(d: Stripe.Dispute): NormalizedDispute {
  return {
    id: d.id,
    paymentIntentId: idOf(d.payment_intent as string | { id: string } | null),
    chargeId: idOf(d.charge as string | { id: string } | null),
    status: d.status,
    amountCents: d.amount,
  };
}

export function normalizeStripeEvent(event: Stripe.Event): PaymentEvent {
  const base = {
    eventId: event.id,
    type: event.type,
    provider: 'stripe' as const,
    livemode: event.livemode,
    createdAt: new Date(event.created * 1000),
  };
  const obj = event.data.object as unknown;
  switch (event.type) {
    case 'checkout.session.completed':
      return { ...base, kind: 'checkout_completed', session: normalizeSession(obj as Stripe.Checkout.Session) };
    case 'checkout.session.async_payment_succeeded':
      return { ...base, kind: 'async_payment_succeeded', session: normalizeSession(obj as Stripe.Checkout.Session) };
    case 'checkout.session.async_payment_failed':
      return { ...base, kind: 'async_payment_failed', session: normalizeSession(obj as Stripe.Checkout.Session) };
    case 'checkout.session.expired':
      return { ...base, kind: 'checkout_expired', session: normalizeSession(obj as Stripe.Checkout.Session) };
    case 'charge.refunded':
      return { ...base, kind: 'charge_refunded', charge: normalizeCharge(obj as Stripe.Charge) };
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed':
      return { ...base, kind: 'refund_updated', refund: normalizeRefund(obj as Stripe.Refund) };
    case 'charge.dispute.created':
      return { ...base, kind: 'dispute_created', dispute: normalizeDispute(obj as Stripe.Dispute) };
    case 'charge.dispute.closed':
      return { ...base, kind: 'dispute_closed', dispute: normalizeDispute(obj as Stripe.Dispute) };
    default:
      return { ...base, kind: 'ignored' };
  }
}

/** Events to enable on the Stripe webhook endpoint (see docs/STRIPE_SETUP.md). */
export const STRIPE_WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'charge.refunded',
  'refund.created',
  'refund.updated',
  'refund.failed',
  'charge.dispute.created',
  'charge.dispute.closed',
] as const;
