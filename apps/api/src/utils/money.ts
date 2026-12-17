/**
 * Money helpers. Every authoritative amount in the system is an integer number of
 * minor units (cents). Floating point is only ever used for display formatting.
 */

export function assertCents(value: number, label = 'amount'): number {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be an integer number of cents (received ${value}).`);
  }
  return value;
}

export function sumCents(values: Array<number | null | undefined>): number {
  let total = 0;
  for (const v of values) {
    if (v === null || v === undefined) continue;
    total += assertCents(v);
  }
  return total;
}

export function multiplyCents(unitCents: number, quantity: number): number {
  assertCents(unitCents, 'unit amount');
  if (!Number.isSafeInteger(quantity)) throw new Error('quantity must be an integer');
  return unitCents * quantity;
}

/**
 * Parse a decimal string such as "25.99" or "25" into cents without using floats.
 * Returns null when the input is not a valid non-negative amount with at most 2 decimals.
 */
export function parseDecimalToCents(input: string): number | null {
  const trimmed = input.trim().replace(/^\$/, '');
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) return null;
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  return whole * 100 + fraction;
}

export function formatCents(cents: number, currency = 'USD', locale = 'en-US'): string {
  assertCents(cents);
  // Display only: dividing by 100 for Intl formatting never feeds back into calculations.
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100);
}

/** Distribute `total` cents across `weights` proportionally, preserving the exact total. */
export function allocateCents(total: number, weights: number[]): number[] {
  assertCents(total);
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (weightSum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => Math.floor((total * w) / weightSum));
  let remainder = total - raw.reduce((a, b) => a + b, 0);
  for (let i = 0; remainder > 0 && i < raw.length; i++, remainder--) raw[i]! += 1;
  return raw;
}
