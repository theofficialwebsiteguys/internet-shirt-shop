import { QueryTypes } from 'sequelize';
import type { OrderMode } from '@iss/shared-types';
import { getConfig } from '../../config/env.js';
import { getSequelize } from '../../database/sequelize.js';

/**
 * Financial overview. Definitions (all integer cents):
 *  - Gross product revenue = sum of item subtotals (before discounts).
 *  - Net sales = gross product revenue - discounts + shipping revenue - refunds. Sales tax collected is EXCLUDED.
 *  - Estimated contribution = net sales - production cost - fulfillment shipping cost - fulfillment tax - known processing fees,
 *    using actual costs where confirmed and estimates otherwise.
 *  - Confirmed contribution = the same, restricted to orders whose production cost, shipping cost and processing fee
 *    are all confirmed by the provider/processor.
 *  - Contribution profit is NOT net profit: it excludes overheads such as software, advertising, samples and taxes on income.
 */

export interface DashboardRange {
  from: Date;
  to: Date;
  mode: OrderMode | 'all';
  /** IANA time zone the daily trend is grouped in (the store owner's). Defaults to UTC. */
  timeZone?: string;
}

export function defaultMode(): OrderMode {
  const c = getConfig();
  if (c.payments.mode === 'mock') return 'mock';
  return c.payments.stripeKeyMode === 'live' ? 'live' : 'test';
}

const PAID = `('paid','partially_refunded','refunded','disputed')`;

function modeClause(mode: DashboardRange['mode']): string {
  return mode === 'all' ? '' : 'AND o.mode = :mode';
}

export async function getDashboard(range: DashboardRange) {
  const sequelize = getSequelize();
  const r = { from: range.from, to: range.to, mode: range.mode };
  const where = `o.payment_status IN ${PAID} AND o.paid_at >= :from AND o.paid_at < :to ${modeClause(range.mode)}`;

  const [totals] = await sequelize.query<Record<string, string | null>>(
    `SELECT
       COUNT(*) AS orders,
       COALESCE(SUM(o.subtotal_cents),0) AS gross_product_revenue,
       COALESCE(SUM(o.discount_cents),0) AS discounts,
       COALESCE(SUM(o.shipping_cents),0) AS shipping_revenue,
       COALESCE(SUM(o.tax_cents),0) AS tax_collected,
       COALESCE(SUM(o.refunded_cents),0) AS refunds,
       COALESCE(SUM(CASE WHEN o.fulfillment_status <> 'cancelled' THEN o.estimated_production_cost_cents ELSE 0 END),0) AS est_production,
       COALESCE(SUM(o.actual_production_cost_cents),0) AS actual_production,
       COUNT(o.actual_production_cost_cents) AS orders_with_actual_production,
       COALESCE(SUM(CASE WHEN o.fulfillment_status <> 'cancelled' THEN o.estimated_fulfillment_shipping_cents ELSE 0 END),0) AS est_shipping,
       COALESCE(SUM(o.actual_fulfillment_shipping_cents),0) AS actual_shipping,
       COALESCE(SUM(o.actual_fulfillment_tax_cents),0) AS fulfillment_tax,
       COALESCE(SUM(o.processing_fee_cents),0) AS processing_fees,
       COUNT(*) FILTER (WHERE o.processing_fee_cents IS NULL) AS orders_unknown_fee,
       COALESCE(SUM(
         CASE WHEN o.fulfillment_status = 'cancelled' AND o.actual_production_cost_cents IS NULL THEN 0
              ELSE COALESCE(o.actual_production_cost_cents, o.estimated_production_cost_cents) END
       ),0) AS blended_production,
       COALESCE(SUM(
         CASE WHEN o.fulfillment_status = 'cancelled' AND o.actual_fulfillment_shipping_cents IS NULL THEN 0
              ELSE COALESCE(o.actual_fulfillment_shipping_cents, o.estimated_fulfillment_shipping_cents, 0) END
       ),0) AS blended_shipping,
       COUNT(*) FILTER (WHERE o.actual_production_cost_cents IS NOT NULL AND o.actual_fulfillment_shipping_cents IS NOT NULL AND o.processing_fee_cents IS NOT NULL) AS confirmed_orders,
       COALESCE(SUM(
         o.subtotal_cents - o.discount_cents + o.shipping_cents - o.refunded_cents
         - o.actual_production_cost_cents - o.actual_fulfillment_shipping_cents - COALESCE(o.actual_fulfillment_tax_cents,0) - o.processing_fee_cents
       ) FILTER (WHERE o.actual_production_cost_cents IS NOT NULL AND o.actual_fulfillment_shipping_cents IS NOT NULL AND o.processing_fee_cents IS NOT NULL),0) AS confirmed_contribution
     FROM orders o WHERE ${where}`,
    { type: QueryTypes.SELECT, replacements: r },
  );
  const n = (k: string) => Number(totals?.[k] ?? 0);

  const [units] = await sequelize.query<{ units: string | null }>(
    `SELECT COALESCE(SUM(i.quantity),0) AS units FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${where}`,
    { type: QueryTypes.SELECT, replacements: r },
  );

  const orders = n('orders');
  const netSales = n('gross_product_revenue') - n('discounts') + n('shipping_revenue') - n('refunds');
  const estimatedContribution = netSales - n('blended_production') - n('blended_shipping') - n('fulfillment_tax') - n('processing_fees');

  const trend = await sequelize.query<{ day: string; orders: string; revenue: string }>(
    `SELECT to_char(date_trunc('day', o.paid_at AT TIME ZONE :tz), 'YYYY-MM-DD') AS day, COUNT(*) AS orders,
            SUM(o.subtotal_cents - o.discount_cents + o.shipping_cents) AS revenue
       FROM orders o WHERE ${where} GROUP BY 1 ORDER BY 1`,
    { type: QueryTypes.SELECT, replacements: { ...r, tz: range.timeZone ?? 'UTC' } },
  );

  const breakdown = (column: string) =>
    sequelize.query<{ label: string; units: string; revenue: string }>(
      `SELECT ${column} AS label, SUM(i.quantity) AS units, SUM(i.line_subtotal_cents) AS revenue
         FROM order_items i JOIN orders o ON o.id = i.order_id
        WHERE ${where} GROUP BY 1 ORDER BY 2 DESC, 3 DESC LIMIT 10`,
      { type: QueryTypes.SELECT, replacements: r },
    );
  const [byProduct, byColor, bySize] = await Promise.all([breakdown('i.product_name'), breakdown('i.color_name'), breakdown('i.size')]);
  const toRows = (rows: Array<{ label: string; units: string; revenue: string }>) => rows.map((x) => ({ label: x.label, units: Number(x.units), revenueCents: Number(x.revenue) }));

  const recentOrders = await sequelize.query(
    `SELECT o.id, o.order_number AS "orderNumber", o.mode, o.customer_name AS "customerName", o.total_cents AS "totalCents",
            o.payment_status AS "paymentStatus", o.fulfillment_status AS "fulfillmentStatus", o.created_at AS "createdAt"
       FROM orders o WHERE o.payment_status <> 'pending' ${range.mode === 'all' ? '' : 'AND o.mode = :mode'}
       ORDER BY o.created_at DESC LIMIT 10`,
    { type: QueryTypes.SELECT, replacements: r },
  );

  const [ops] = await sequelize.query<Record<string, string>>(
    `SELECT
       (SELECT COUNT(*) FROM background_jobs WHERE status = 'dead') AS dead_jobs,
       (SELECT COUNT(*) FROM orders WHERE payment_status = 'paid' AND fulfillment_status = 'awaiting_approval') AS pending_approvals,
       (SELECT COUNT(*) FROM orders WHERE payment_status = 'paid' AND fulfillment_hold_reason IS NOT NULL AND fulfillment_status IN ('not_submitted','failed')) AS held_orders,
       (SELECT COUNT(*) FROM orders WHERE fulfillment_status = 'failed') AS failed_fulfillment,
       (SELECT COUNT(*) FROM fulfillment_orders WHERE attention_required) AS attention`,
    { type: QueryTypes.SELECT },
  );

  return {
    range: { from: range.from.toISOString(), to: range.to.toISOString(), mode: range.mode },
    totals: {
      orders,
      unitsSold: Number(units?.units ?? 0),
      grossProductRevenueCents: n('gross_product_revenue'),
      discountsCents: n('discounts'),
      shippingRevenueCents: n('shipping_revenue'),
      refundsCents: n('refunds'),
      netSalesCents: netSales,
      taxCollectedCents: n('tax_collected'),
      averageOrderValueCents: orders ? Math.round((n('gross_product_revenue') - n('discounts') + n('shipping_revenue')) / orders) : 0,
      estimatedProductionCostCents: n('est_production'),
      actualProductionCostCents: n('actual_production'),
      ordersWithActualProductionCost: n('orders_with_actual_production'),
      estimatedShippingCostCents: n('est_shipping'),
      actualShippingCostCents: n('actual_shipping'),
      fulfillmentTaxCents: n('fulfillment_tax'),
      processingFeesCents: n('processing_fees'),
      ordersWithUnknownProcessingFee: n('orders_unknown_fee'),
      estimatedContributionCents: estimatedContribution,
      confirmedContributionCents: n('confirmed_contribution'),
      confirmedOrders: n('confirmed_orders'),
    },
    trend: trend.map((t) => ({ day: t.day, orders: Number(t.orders), revenueCents: Number(t.revenue) })),
    bestSellers: { products: toRows(byProduct), colors: toRows(byColor), sizes: toRows(bySize) },
    recentOrders,
    operations: {
      deadJobs: Number(ops?.dead_jobs ?? 0),
      pendingApprovals: Number(ops?.pending_approvals ?? 0),
      heldOrders: Number(ops?.held_orders ?? 0),
      failedFulfillment: Number(ops?.failed_fulfillment ?? 0),
      attentionRequired: Number(ops?.attention ?? 0),
    },
  };
}

/** Revenue and orders by marketing attribution (last touch), for Admin > Analytics. */
export async function getAttributionReport(range: DashboardRange) {
  const sequelize = getSequelize();
  const r = { from: range.from, to: range.to, mode: range.mode };
  const where = `o.payment_status IN ${PAID} AND o.paid_at >= :from AND o.paid_at < :to ${modeClause(range.mode)}`;
  const group = (expr: string) =>
    sequelize.query<{ label: string | null; orders: string; revenue: string }>(
      `SELECT ${expr} AS label, COUNT(*) AS orders, SUM(o.subtotal_cents - o.discount_cents + o.shipping_cents - o.refunded_cents) AS revenue
         FROM orders o LEFT JOIN marketing_attributions a ON a.order_id = o.id
        WHERE ${where} GROUP BY 1 ORDER BY 3 DESC NULLS LAST LIMIT 25`,
      { type: QueryTypes.SELECT, replacements: r },
    );
  const [bySource, byCampaign, byLandingProduct, byLandingCollection, byReferrer] = await Promise.all([
    group(`COALESCE(a.source, CASE WHEN a.referrer_host IS NOT NULL THEN 'referral' ELSE '(direct / unknown)' END)`),
    group(`COALESCE(a.source || ' / ' || COALESCE(a.campaign, '(no campaign)'), '(none)')`),
    group(`COALESCE(a.landing_product_slug, '(not a product page)')`),
    group(`COALESCE(a.landing_collection_slug, '(not a collection page)')`),
    group(`COALESCE(a.referrer_host, '(none)')`),
  ]);
  const rows = (x: Array<{ label: string | null; orders: string; revenue: string }>) => x.map((y) => ({ label: y.label ?? '(unknown)', orders: Number(y.orders), revenueCents: Number(y.revenue ?? 0) }));
  return {
    range: { from: range.from.toISOString(), to: range.to.toISOString(), mode: range.mode },
    bySource: rows(bySource),
    byCampaign: rows(byCampaign),
    byLandingProduct: rows(byLandingProduct),
    byLandingCollection: rows(byLandingCollection),
    byReferrer: rows(byReferrer),
  };
}
