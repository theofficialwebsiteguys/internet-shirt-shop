import { describe, expect, it } from 'vitest';
import { calculateShipping, type ShippableLine } from '../../modules/shipping/shipping.service.js';
import { allocateCents, assertCents, multiplyCents, parseDecimalToCents, sumCents } from '../../utils/money.js';

describe('money (integer cents only)', () => {
  it('rejects fractional or unsafe amounts', () => {
    expect(() => assertCents(10.5)).toThrow();
    expect(() => assertCents(Number.MAX_SAFE_INTEGER + 2)).toThrow();
    expect(assertCents(2599)).toBe(2599);
  });
  it('sums and multiplies exactly', () => {
    expect(sumCents([2599, 2599, 2899])).toBe(8097);
    expect(multiplyCents(2599, 3)).toBe(7797);
    expect(() => multiplyCents(2599, 1.5)).toThrow();
  });
  it('parses decimal strings without floating point error', () => {
    expect(parseDecimalToCents('25.99')).toBe(2599);
    expect(parseDecimalToCents('0.1')).toBe(10);
    expect(parseDecimalToCents('12.345')).toBeNull();
    expect(parseDecimalToCents('abc')).toBeNull();
  });
  it('allocates a total across weights without losing a cent', () => {
    const parts = allocateCents(1000, [1, 1, 1]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(1000);
    expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
  });
});

const rule = {
  id: 'rule-us',
  countryCode: 'US',
  firstItemCents: 495,
  additionalItemCents: 200,
  groupBy: 'provider' as const,
  freeShippingEnabled: false,
  freeShippingThresholdCents: null as number | null,
  estimatedProviderFirstItemCents: 475 as number | null,
  estimatedProviderAdditionalItemCents: 240 as number | null,
  estimatedDaysMin: null,
  estimatedDaysMax: null,
};
const line = (quantity: number, printProviderId = 99, provider = 'printify'): ShippableLine => ({
  fulfillmentProvider: provider,
  printProviderId,
  quantity,
  lineSubtotalCents: 2599 * quantity,
});

describe('shipping calculation', () => {
  it('charges $4.95 for a single shirt', () => {
    expect(calculateShipping(rule, [line(1)]).amountCents).toBe(495);
  });
  it('charges the additional-item rate (not another $4.95) for extra shirts', () => {
    const q = calculateShipping(rule, [line(2), line(1)]);
    expect(q.amountCents).toBe(495 + 2 * 200);
    expect(q.amountCents).toBeLessThan(3 * 495);
  });
  it('charges a first-item rate per print provider because those ship separately', () => {
    const q = calculateShipping(rule, [line(1, 99), line(1, 27)]);
    expect(q.groups).toHaveLength(2);
    expect(q.amountCents).toBe(495 * 2);
  });
  it('keeps the estimated provider expense separate from the customer charge', () => {
    const q = calculateShipping(rule, [line(3)]);
    expect(q.amountCents).toBe(895);
    expect(q.estimatedProviderCostCents).toBe(475 + 2 * 240);
  });
  it('reports unknown provider cost as null rather than inventing one', () => {
    const q = calculateShipping({ ...rule, estimatedProviderFirstItemCents: null }, [line(1)]);
    expect(q.estimatedProviderCostCents).toBeNull();
  });
  it('never applies free shipping unless the owner enables it', () => {
    expect(calculateShipping({ ...rule, freeShippingThresholdCents: 5000 }, [line(5)]).freeShippingApplied).toBe(false);
    const enabled = { ...rule, freeShippingEnabled: true, freeShippingThresholdCents: 7500 };
    expect(calculateShipping(enabled, [line(2)]).remainingForFreeShippingCents).toBe(7500 - 5198);
    expect(calculateShipping(enabled, [line(3)]).amountCents).toBe(0);
  });
});
