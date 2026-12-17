import type { ShippingQuote, ShippingSummary } from '@iss/shared-types';
import { ShippingRule } from '../../database/models/index.js';

/**
 * Customer shipping charges (revenue) are computed from owner-configured ShippingRules.
 * They are deliberately separate from:
 *   - estimated fulfillment shipping expense (rule's estimated_provider_* fields, or a Printify quote), and
 *   - actual fulfillment shipping expense (Printify order total_shipping, recorded after submission).
 *
 * Items are grouped by fulfillment provider + print provider (rule.groupBy = 'provider'), because
 * items made by different print providers ship separately and each shipment has its own first-item cost.
 * Additional items in the same group are charged the additional-item rate, never another full first-item rate.
 */

export interface ShippableLine {
  fulfillmentProvider: string;
  printProviderId: number | null;
  quantity: number;
  lineSubtotalCents: number;
}

export interface ShippingCalculation extends ShippingQuote {
  ruleId: string;
  estimatedProviderCostCents: number | null;
  deliveryEstimateDays: { min: number; max: number } | null;
}

export function groupKey(line: ShippableLine, groupBy: 'provider' | 'order'): string {
  if (groupBy === 'order') return 'order';
  return `${line.fulfillmentProvider}:${line.printProviderId ?? 'default'}`;
}

/** Pure calculation, unit-testable without a database. */
export function calculateShipping(rule: Pick<ShippingRule,
  'id' | 'countryCode' | 'firstItemCents' | 'additionalItemCents' | 'groupBy' | 'freeShippingEnabled' |
  'freeShippingThresholdCents' | 'estimatedProviderFirstItemCents' | 'estimatedProviderAdditionalItemCents' |
  'estimatedDaysMin' | 'estimatedDaysMax'>, lines: ShippableLine[]): ShippingCalculation {
  const groups = new Map<string, number>();
  let subtotal = 0;
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) continue;
    const key = groupKey(line, rule.groupBy);
    groups.set(key, (groups.get(key) ?? 0) + line.quantity);
    subtotal += line.lineSubtotalCents;
  }

  const groupCharges = [...groups.entries()].map(([group, units]) => ({
    group,
    units,
    amountCents: units > 0 ? rule.firstItemCents + (units - 1) * rule.additionalItemCents : 0,
  }));
  let amount = groupCharges.reduce((sum, g) => sum + g.amountCents, 0);

  const threshold = rule.freeShippingEnabled ? rule.freeShippingThresholdCents : null;
  const freeApplied = threshold !== null && subtotal >= threshold && groups.size > 0;
  if (freeApplied) amount = 0;

  const estFirst = rule.estimatedProviderFirstItemCents;
  const estAdditional = rule.estimatedProviderAdditionalItemCents;
  const estimatedProviderCostCents = estFirst === null || estAdditional === null
    ? null
    : groupCharges.reduce((sum, g) => sum + estFirst + (g.units - 1) * estAdditional, 0);

  return {
    ruleId: rule.id,
    amountCents: amount,
    label: freeApplied ? 'Free standard shipping' : 'Standard shipping',
    country: rule.countryCode,
    freeShippingApplied: freeApplied,
    freeShippingThresholdCents: threshold,
    remainingForFreeShippingCents: threshold !== null && !freeApplied ? Math.max(0, threshold - subtotal) : null,
    groups: groupCharges,
    estimatedProviderCostCents,
    deliveryEstimateDays:
      rule.estimatedDaysMin && rule.estimatedDaysMax ? { min: rule.estimatedDaysMin, max: rule.estimatedDaysMax } : null,
  };
}

export async function getActiveRule(countryCode: string): Promise<ShippingRule | null> {
  return ShippingRule.findOne({ where: { countryCode: countryCode.toUpperCase(), isActive: true } });
}

export async function quoteShipping(lines: ShippableLine[], countryCode = 'US'): Promise<ShippingCalculation | null> {
  const rule = await getActiveRule(countryCode);
  if (!rule) return null;
  return calculateShipping(rule, lines);
}

export async function shippingSummaries(allowedCountries: string[]): Promise<ShippingSummary[]> {
  const rules = await ShippingRule.findAll({ where: { isActive: true } });
  return rules
    .filter((r) => allowedCountries.includes(r.countryCode))
    .map((r) => ({
      country: r.countryCode,
      firstItemCents: r.firstItemCents,
      additionalItemCents: r.additionalItemCents,
      freeShippingThresholdCents: r.freeShippingEnabled ? r.freeShippingThresholdCents : null,
      estimatedBusinessDaysMin: r.estimatedDaysMin,
      estimatedBusinessDaysMax: r.estimatedDaysMax,
    }));
}
