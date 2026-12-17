import type { FulfillmentStatus, PaymentStatus } from '@iss/shared-types';

/**
 * Order state rules. Payment and fulfillment are tracked independently:
 * a refund never implies a cancelled manufacturing order, and vice versa.
 */

const FULFILLMENT_RANK: Record<FulfillmentStatus, number> = {
  not_submitted: 0,
  awaiting_approval: 1,
  submitted: 2,
  in_production: 3,
  partially_shipped: 4,
  shipped: 5,
  delivered: 6,
  failed: -1,
  cancelled: -2,
};

/**
 * Decide the next fulfillment status. Progress is monotonic so stale or out-of-order provider
 * data can never move an order backwards. `cancelled` and `failed` are only accepted from an
 * authoritative provider read, and never once goods have shipped.
 */
export function nextFulfillmentStatus(current: FulfillmentStatus, incoming: FulfillmentStatus, authoritative: boolean): FulfillmentStatus {
  if (incoming === current) return current;
  if (incoming === 'cancelled') {
    if (!authoritative) return current;
    return FULFILLMENT_RANK[current] >= FULFILLMENT_RANK.partially_shipped ? current : 'cancelled';
  }
  if (incoming === 'failed') {
    if (!authoritative) return current;
    return FULFILLMENT_RANK[current] >= FULFILLMENT_RANK.partially_shipped ? current : 'failed';
  }
  if (current === 'cancelled') return current; // terminal
  if (current === 'failed') return incoming; // recovered (e.g. resubmitted)
  return FULFILLMENT_RANK[incoming] > FULFILLMENT_RANK[current] ? incoming : current;
}

export function fulfillmentRank(status: FulfillmentStatus): number {
  return FULFILLMENT_RANK[status];
}

/**
 * Derive payment status from money movements. A dispute overrides while open.
 */
export function derivePaymentStatus(opts: {
  paid: boolean;
  totalCents: number;
  refundedCents: number;
  disputeOpen: boolean;
  fallback: PaymentStatus;
}): PaymentStatus {
  if (!opts.paid) return opts.fallback;
  if (opts.disputeOpen) return 'disputed';
  if (opts.refundedCents >= opts.totalCents && opts.totalCents > 0) return 'refunded';
  if (opts.refundedCents > 0) return 'partially_refunded';
  return 'paid';
}

/** Payment states that represent money actually received. */
export const PAID_STATES: ReadonlySet<PaymentStatus> = new Set(['paid', 'partially_refunded', 'refunded', 'disputed']);

/** A pending/expired/failed order may become paid (e.g. delayed settlement); a paid order never becomes unpaid. */
export function canTransitionToPaid(current: PaymentStatus): boolean {
  return current === 'pending' || current === 'expired' || current === 'failed';
}

export const FULFILLMENT_LABELS: Record<FulfillmentStatus, { label: string; description: string }> = {
  not_submitted: { label: 'Order received', description: 'We have received your order and are preparing it for production.' },
  awaiting_approval: { label: 'Preparing for production', description: 'Your order is being reviewed before it goes into production.' },
  submitted: { label: 'Sent to production', description: 'Your order has been sent to our print partner.' },
  in_production: { label: 'In production', description: 'Your shirts are being printed.' },
  partially_shipped: { label: 'Partially shipped', description: 'Part of your order has shipped. The remaining items will ship separately.' },
  shipped: { label: 'Shipped', description: 'Your order is on its way.' },
  delivered: { label: 'Delivered', description: 'The carrier reports your order as delivered.' },
  failed: { label: 'Needs attention', description: 'We ran into a problem preparing your order and are working on it. We will contact you if we need anything.' },
  cancelled: { label: 'Cancelled', description: 'This order has been cancelled.' },
};
