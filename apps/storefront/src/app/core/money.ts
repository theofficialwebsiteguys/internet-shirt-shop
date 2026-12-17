/** Money helpers. Every amount crossing the API is an integer number of cents. */

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(currency: string): Intl.NumberFormat {
  let found = formatters.get(currency);
  if (!found) {
    found = new Intl.NumberFormat('en-US', { style: 'currency', currency });
    formatters.set(currency, found);
  }
  return found;
}

export function formatMoney(cents: number, currency = 'USD'): string {
  return formatter(currency).format(cents / 100);
}

/** "$24.00" for a single price, "$24.00 – $29.00" when variants differ. */
export function formatPriceRange(fromCents: number, toCents: number, currency = 'USD'): string {
  return fromCents === toCents
    ? formatMoney(fromCents, currency)
    : `${formatMoney(fromCents, currency)} – ${formatMoney(toCents, currency)}`;
}
